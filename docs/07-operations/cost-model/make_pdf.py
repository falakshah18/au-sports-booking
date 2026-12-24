#!/usr/bin/env python3
"""Ahmedabad University Sports Booking cost model: reads inputs.json, writes ../cost-model.pdf and prints the tables.

    python make_pdf.py              # writes docs/07-operations/cost-model.pdf
    python make_pdf.py --markdown   # also prints the Markdown tables used in cost-model.md
    python make_pdf.py --png DIR    # also renders each PDF page to DIR/page-N.png (needs pypdfium2)

Needs matplotlib and reportlab. Without them locally, from the repository root (Git Bash: export
MSYS_NO_PATHCONV=1 first):

    docker run --rm -v "$PWD/docs/07-operations:/work" -w /work/cost-model au-test-base \
      uv run --with matplotlib --with reportlab python make_pdf.py

All numbers come from inputs.json; nothing below is a price or a measurement.
"""

from __future__ import annotations

import argparse
import calendar
import io
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.enums import TA_LEFT  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet  # noqa: E402
from reportlab.lib.units import cm  # noqa: E402
from reportlab.platypus import (  # noqa: E402
    Image,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "cost-model.pdf"

# Validated categorical slots (dataviz reference palette, light mode); scenarios use 1-3 in order.
BLUE, ORANGE, AQUA, YELLOW = "#257de0", "#f47230", "#00b894", "#f2a600"
TEXT, MUTED, GRID, CRIT = "#191919", "#666666", "#e3e3e3", "#c62828"
SCEN_COLOURS = {"Low": AQUA, "Expected": BLUE, "Peak": ORANGE}
FIXED, VARIABLE = BLUE, ORANGE


# --------------------------------------------------------------------------------------- model


def load() -> dict:
    return json.loads((HERE / "inputs.json").read_text(encoding="utf-8"))


def month_rows(d: dict, scen: dict, *, sql_hour: float | None = None) -> list[dict]:
    """One dict per month of the model year: usage, fixed and variable lines in USD."""
    p, m, a, cal = d["prices"], d["measured"], d["app"], d["calendar"]
    year = d["meta"]["year"]
    users = d["students"]["total"] * scen["user_share"]
    cap_day = a["courts"] * a["slots_per_court_per_day"] * a["open_days_per_week"] / 7
    rows = []
    for i, name in enumerate(cal["months"]):
        days = calendar.monthrange(year, i + 1)[1]
        hours = days * 24
        frac = hours / 730  # Google bills GiB-month items over a 730-hour month
        act = cal["activity"][i]

        fixed = {
            "Cloud SQL instance (db-f1-micro)": (sql_hour or p["sql_f1_micro_hour"]) * hours,
            "Cloud SQL SSD storage (10 GiB)": p["sql_ssd_gib_month"] * m["sql_disk_gib"] * frac,
            "Cloud SQL backups": p["sql_backup_gib_month"] * m["sql_backup_gib"] * frac,
            "Secret Manager": max(0, m["secret_active_versions"] - p["secret_free_versions"])
            * p["secret_version_month"] * frac,
            "Artifact Registry": max(0, m["ar_gib_steady"] - p["ar_free_gib"]) * p["ar_gib_month"] * frac,
            "Cloud Scheduler": max(0, m["scheduler_jobs"] - p["scheduler_free_jobs"]) * p["scheduler_job_month"],
            "Cloud Storage (build buckets)": m["buckets_gib"] * p["gcs_standard_gib_month"] * frac,
        }

        bookings = cap_day * scen["occupancy"] * act * days
        sessions = bookings * scen["sessions_per_booking"]
        staff_day = (
            scen["staff_screens"] * scen["staff_hours"] * a["staff_requests_per_screen_hour"] * max(act, 0.5)
            + scen["staff_other_requests_per_day"] * act
        )
        user_req = sessions * a["requests_per_student_session"] + staff_day * days
        tick_req = m["tick_requests_per_day"] * days
        req = user_req + tick_req
        inst_s = user_req * m["user_request_billable_s"] + tick_req * m["tick_billable_s"]
        vcpu_s, gib_s = inst_s * m["run_vcpu"], inst_s * m["run_memory_gib"]
        run_gross = vcpu_s * p["run_vcpu_s"] + gib_s * p["run_gib_s"] + req / 1e6 * p["run_per_million_requests"]
        tick_gross = tick_req * m["tick_billable_s"] * (p["run_vcpu_s"] + p["run_gib_s"]) + tick_req / 1e6 * p[
            "run_per_million_requests"
        ]
        run_bill = (
            max(0, vcpu_s - p["run_free_vcpu_s"]) * p["run_vcpu_s"]
            + max(0, gib_s - p["run_free_gib_s"]) * p["run_gib_s"]
            + max(0, req - p["run_free_requests"]) / 1e6 * p["run_per_million_requests"]
        )
        api_gb = user_req * m["api_response_kb"] / 1e6
        egress = api_gb * 1e9 / 2**30 * p["egress_per_gib"]
        registered = users * cal["registered"][i]
        new_users = users * cal["new"][i]
        active = registered * (0.35 + 0.65 * act)
        hosting_gb = (
            new_users * a["devices_per_user"] * a["first_visit_mb"] / 1000
            + active * a["deploys_per_month"] * a["update_mb_per_deploy"] / 1000
            + sessions * a["shell_mb_per_session"] / 1000
            + api_gb  # API answers pass through Hosting's rewrite as well
        )
        photos_gib = registered * a["id_photo_mb_per_student"] / 1024
        log_gib = (m["log_base_mb_per_day"] * days * 1e6 + req * m["log_kb_per_request"] * 1e3) / 2**30
        variable = {
            "Cloud Run compute and requests": run_bill,
            "Cloud Run egress": egress,
            "Firebase Hosting transfer": max(0, hosting_gb - p["hosting_free_gb_month"]) * p["hosting_gb"],
            "ID photo storage": photos_gib * p["gcs_standard_gib_month"] * frac,
            "Cloud Logging": max(0, log_gib - p["logging_free_gib"]) * p["logging_gib"],
            "Cloud Build": max(0, m["builds_per_month"] * m["build_minutes_each"] - p["build_free_minutes"])
            * p["build_minute"],
            "Email (Gmail SMTP)": 0.0,
        }
        renewals = users * cal["new"][i - a["renewal_months"]] if i >= a["renewal_months"] else 0.0
        emails = new_users + 2 * renewals + bookings * a["admin_cancel_share"]
        f, v = sum(fixed.values()), sum(variable.values())
        rows.append(
            dict(
                month=name, days=days, activity=act, bookings=bookings, sessions=sessions, requests=req,
                user_requests=user_req, vcpu_s=vcpu_s, run_gross=run_gross, tick_gross=tick_gross,
                hosting_gb=hosting_gb, api_gb=api_gb, log_gib=log_gib, photos_gib=photos_gib,
                registered=registered, emails=emails, fixed=fixed, variable=variable,
                fixed_usd=f, variable_usd=v, total_usd=f + v,
            )
        )
    return rows


def run_model(d: dict) -> dict:
    return {name: month_rows(d, s) for name, s in d["scenarios"].items()}


def sensitivity(d: dict, bookings_per_day: list[float], *, sql_hour: float | None = None) -> list[float]:
    """Monthly bill (USD, 30-day teaching month) of the Expected scenario at a given booking rate."""
    base = dict(d["scenarios"]["Expected"])
    a = d["app"]
    cap_day = a["courts"] * a["slots_per_court_per_day"]
    scale = d["calendar"]["activity"][8]  # September: 30 days
    out = []
    for b in bookings_per_day:
        scen = dict(base, occupancy=b / cap_day / scale)  # so September has b bookings a day
        out.append(month_rows(d, scen, sql_hour=sql_hour)[8]["total_usd"])
    return out


def break_even_bookings(d: dict) -> float:
    """Bookings per day (Expected behaviour) at which Cloud Run leaves its free tier."""
    lo, hi = 0.0, 20000.0
    for _ in range(60):
        mid = (lo + hi) / 2
        scen = dict(d["scenarios"]["Expected"])
        a = d["app"]
        scen["occupancy"] = mid / (a["courts"] * a["slots_per_court_per_day"]) / d["calendar"]["activity"][8]
        row = month_rows(d, scen)[8]
        if row["variable"]["Cloud Run compute and requests"] > 0:
            hi = mid
        else:
            lo = mid
    return lo


# --------------------------------------------------------------------------------------- helpers


def inr(d: dict, usd: float) -> float:
    return usd * d["fx"]["inr_per_usd"]


def fmt_inr(x: float, dec: int = 0) -> str:
    return f"INR {x:,.{dec}f}"


def summary(d: dict, res: dict) -> dict:
    out = {}
    gst = 1 + d["gst_rate"]
    for name, rows in res.items():
        fixed = sum(r["fixed_usd"] for r in rows)
        var = sum(r["variable_usd"] for r in rows)
        bookings = sum(r["bookings"] for r in rows)
        users = d["students"]["total"] * d["scenarios"][name]["user_share"]
        out[name] = dict(
            users=users,
            bookings_year=bookings,
            busy_bookings_day=max(r["bookings"] / r["days"] for r in rows),
            fixed_month_inr=inr(d, fixed / 12),
            variable_month_inr=inr(d, var / 12),
            variable_max_inr=inr(d, max(r["variable_usd"] for r in rows)),
            month_avg_inr=inr(d, (fixed + var) / 12),
            month_min_inr=inr(d, min(r["total_usd"] for r in rows)),
            month_max_inr=inr(d, max(r["total_usd"] for r in rows)),
            year_inr=inr(d, fixed + var),
            year_inr_gst=inr(d, fixed + var) * gst,
            year_usd=fixed + var,
            per_booking_inr=inr(d, fixed + var) / bookings,
            per_user_month_inr=inr(d, (fixed + var) / 12) / users,
            run_gross_max_inr=inr(d, max(r["run_gross"] for r in rows)),
            run_gross_jan_inr=inr(d, rows[0]["run_gross"]),
            tick_gross_inr=inr(d, rows[0]["tick_gross"]),
            requests_max=max(r["requests"] for r in rows),
            vcpu_max=max(r["vcpu_s"] for r in rows),
            hosting_max=max(r["hosting_gb"] for r in rows),
            emails_max_month=max(r["emails"] for r in rows),
        )
    return out


def optimisations(d: dict) -> list[dict]:
    """Ranked recommendations; savings in INR a month before GST."""
    p, m = d["prices"], d["measured"]
    fx = d["fx"]["inr_per_usd"]
    tick_req = m["tick_requests_per_day"] * 30
    tick_inst = tick_req * m["tick_billable_s"]
    tick_gross = (tick_inst * (p["run_vcpu_s"] + p["run_gib_s"]) + tick_req / 1e6 * p["run_per_million_requests"]) * fx
    disabled = m["secret_active_versions"] - m["secret_enabled_versions"]
    over = max(0, m["secret_active_versions"] - p["secret_free_versions"])
    night_h = 6 * 30
    g1_extra = (p["sql_g1_small_hour"] - p["sql_f1_micro_hour"]) * 730 * fx
    return [
        dict(action=f"Raise or remove the Firebase-generated INR {d['spend_cap_inr']} spend cap on Cloud Run "
             "(Billing > Budgets and caps). It was lifted for December 2026 only.",
             saves="Prevents an outage like 20 Dec 2026", risk="None", do="Do now (billing owner)"),
        dict(action=f"Raise the alerts-only budget from INR {d['budget_alert_inr']} to INR 1,500 (alerts at 50, 90, 100, 150%). "
             f"INR {d['budget_alert_inr']} is below the fixed floor, so it alerts every month.",
             saves="INR 0; alerts that mean something", risk="None", do="Do now (billing owner)"),
        dict(action="Fix the uptime check api-health: Git Bash had rewritten its path to /C:/Users/.../api/v1/health, "
             "which Hosting answers with the app page, so it could never fail. Now /api/v1/health.",
             saves="INR 0 (about INR 10 more Cloud Run usage, inside the free tier)", risk="None", do="Done 23 Dec 2026"),
        dict(action=f"Destroy the {disabled} disabled secret versions: disabled versions are billed "
             f"({m['secret_active_versions']} active, {p['secret_free_versions']} free).",
             saves=f"INR {over * p['secret_version_month'] * fx:,.0f}", risk="Permanent; check 'latest' works first", do="Do"),
        dict(action="Delete the leftover Cloud Run job 'worker' (20 Dec 2026, unused).",
             saves="INR 0; tidier", risk="None", do="Do"),
        dict(action="Stay on db-f1-micro; watch its memory (peaks at 100%) and move to db-g1-small only if pages slow down.",
             saves=f"Avoids INR {g1_extra:,.0f} a month", risk="Shared-core has no SLA", do="Watch"),
        dict(action="Wake-up every 5 minutes instead of every minute.",
             saves=f"INR 0 on the bill; INR {tick_gross * 0.8:,.0f} less against the cap",
             risk="Emails up to 5 min late", do="Optional"),
        dict(action="Cloud SQL SSD to HDD (10 GiB).",
             saves=f"INR {(p['sql_ssd_gib_month'] - p['sql_hdd_gib_month']) * m['sql_disk_gib'] * fx:,.0f}",
             risk="New instance, migration, downtime; slower disk", do="Not now"),
        dict(action="Stop Cloud SQL 6 hours a night (a stopped instance pays for its idle IPv4 address).",
             saves=f"INR {(p['sql_f1_micro_hour'] - p['sql_idle_ipv4_hour']) * night_h * fx:,.0f}",
             risk="Breaks the wake-up and the 03:15 purge", do="No"),
        dict(action="Fewer backups (14 to 7) or point-in-time recovery off.",
             saves=f"under INR {p['sql_backup_gib_month'] * m['sql_backup_gib'] / 2 * fx + 1:,.0f}",
             risk="Shorter recovery window", do="No"),
        dict(action="Committed use discount or Enterprise Plus.",
             saves="None: no discount for shared-core; Enterprise Plus costs more", risk="-", do="No"),
    ]


# --------------------------------------------------------------------------------------- charts


def style() -> None:
    plt.rcParams.update({
        "font.family": "DejaVu Sans", "font.size": 9, "text.color": TEXT, "axes.labelcolor": TEXT,
        "axes.edgecolor": "#bdbdbd", "axes.linewidth": 0.8, "xtick.color": MUTED, "ytick.color": MUTED,
        "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "axes.grid.axis": "y",
        "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True, "legend.frameon": False,
        "axes.titlesize": 10, "axes.titleweight": "bold", "axes.titlelocation": "left", "savefig.dpi": 200,
    })


FIG_W = 6.85  # inches: the PDF text width, so 9 pt in a chart prints as 9 pt


def figure(h: float, *args, **kw):
    return plt.subplots(*args, figsize=(FIG_W, h), layout="constrained", **kw)


def png(fig) -> io.BytesIO:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", facecolor="white")
    plt.close(fig)
    buf.seek(0)
    return buf


def inr_axis(ax, axis: str = "y") -> None:
    f = FuncFormatter(lambda v, _: f"{v:,.0f}")
    (ax.yaxis if axis == "y" else ax.xaxis).set_major_formatter(f)


def chart_fixed_variable(d, sm) -> io.BytesIO:
    names = list(sm)
    fixed = [sm[n]["fixed_month_inr"] for n in names]
    var = [sm[n]["variable_month_inr"] for n in names]
    fig, ax = figure(2.8)
    ax.barh(names, fixed, color=FIXED, height=0.55, label="Fixed (paid even with no users)")
    ax.barh(names, var, left=fixed, color=VARIABLE, height=0.55, label="Variable (grows with use)",
            edgecolor="white", linewidth=1.5)
    for i, n in enumerate(names):
        tot = fixed[i] + var[i]
        ax.text(tot + 15, i, f"INR {tot:,.0f}  (USD {tot / d['fx']['inr_per_usd']:,.2f})  - variable INR {var[i]:,.0f}",
                va="center", fontsize=8.5, color=TEXT)
    ax.set_xlim(0, max(f + v for f, v in zip(fixed, var)) * 1.75)
    ax.invert_yaxis()
    ax.grid(axis="x"), ax.grid(axis="y", visible=False)
    inr_axis(ax, "x")
    ax.set_xlabel("Average month of 2027, INR before GST")
    ax.set_title("Fixed vs variable cost per month")
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.3), ncol=2, fontsize=8.5)
    return png(fig)


def chart_fixed_pie(d, res) -> io.BytesIO:
    rows = res["Expected"]
    agg: dict[str, float] = {}
    for r in rows:
        for k, v in r["fixed"].items():
            agg[k] = agg.get(k, 0) + v / 12
    main = ["Cloud SQL instance (db-f1-micro)", "Cloud SQL SSD storage (10 GiB)", "Cloud SQL backups"]
    vals = [agg[k] for k in main] + [sum(v for k, v in agg.items() if k not in main)]
    labels = ["Cloud SQL instance\n(db-f1-micro)", "Cloud SQL SSD\n(10 GiB)", "Cloud SQL backups", "Secrets, images,\nbuckets, scheduler"]
    fx = d["fx"]["inr_per_usd"]
    tot = sum(vals)
    fig, ax = figure(2.5)
    wedges, _ = ax.pie(vals, colors=[BLUE, ORANGE, AQUA, YELLOW], startangle=90, counterclock=False,
                       wedgeprops=dict(width=0.38, edgecolor="white", linewidth=2))
    ax.text(0, 0.08, f"INR {tot * fx:,.0f}", ha="center", va="center", fontsize=12, fontweight="bold")
    ax.text(0, -0.16, "fixed / month", ha="center", va="center", fontsize=8, color=MUTED)
    leg = [f"{l.replace(chr(10), ' ')}: INR {v * fx:,.0f} ({v / tot:.0%})" for l, v in zip(labels, vals)]
    ax.legend(wedges, leg, loc="center left", bbox_to_anchor=(0.95, 0.5), fontsize=9)
    ax.set_title("What the fixed cost is made of (average month)")
    ax.axis("equal")
    return png(fig)


def chart_monthly(d, res) -> io.BytesIO:
    months = d["calendar"]["months"]
    fig, (ax1, ax2) = figure(5.2, 2, 1, sharex=True, gridspec_kw=dict(height_ratios=[1.2, 1]))
    x = range(12)
    for n, rows in res.items():
        y = [inr(d, r["total_usd"]) for r in rows]
        ax1.plot(x, y, color=SCEN_COLOURS[n], lw=2, marker="o", ms=4, label=n)
    ymax = max(inr(d, r["total_usd"]) for rows in res.values() for r in rows)
    ax1.set_ylim(0, ymax * 1.25)
    inr_axis(ax1)
    ax1.set_ylabel("INR before GST")
    ax1.set_title("Monthly cost, January-December 2027")
    ax1.legend(loc="lower center", ncol=3, fontsize=8.5)
    fixed_jan = inr(d, res["Expected"][0]["fixed_usd"])
    ax1.annotate("Cloud SQL is billed by the hour, so 28-day February is the cheapest month.\n"
                 "The fixed cost hides most of the seasonal demand shown below.",
                 xy=(1, inr(d, res["Low"][1]["total_usd"])), xytext=(1.6, fixed_jan * 0.42),
                 fontsize=8, color=MUTED, arrowprops=dict(arrowstyle="-", color=MUTED, lw=0.8))
    w = 0.27
    for k, (n, rows) in enumerate(res.items()):
        ax2.bar([i + (k - 1) * w for i in x], [r["bookings"] for r in rows], width=w - 0.03,
                color=SCEN_COLOURS[n], label=n)
    inr_axis(ax2)
    ax2.set_ylabel("Bookings per month")
    ax2.set_title("Demand: court bookings per month (academic calendar)")
    ax2.set_xticks(list(x), months)
    ax2.set_ylim(0, max(r["bookings"] for rows in res.values() for r in rows) * 1.12)
    ax2.legend(loc="upper center", bbox_to_anchor=(0.44, 1.0), ncol=1, fontsize=8)
    return png(fig)


def chart_unit(d, sm) -> io.BytesIO:
    names = list(sm)
    fig, (a1, a2) = figure(2.4, 1, 2)
    for ax, key, title, unit in (
        (a1, "per_booking_inr", "Cost per booking", "INR per booking"),
        (a2, "per_user_month_inr", "Cost per signed-up student", "INR per student per month"),
    ):
        vals = [sm[n][key] for n in names]
        ax.bar(names, vals, color=[SCEN_COLOURS[n] for n in names], width=0.55)
        for i, v in enumerate(vals):
            ax.text(i, v + max(vals) * 0.03, f"INR {v:,.2f}", ha="center", fontsize=8.5)
        ax.set_ylim(0, max(vals) * 1.25)
        ax.set_title(title)
        ax.set_ylabel(unit)
    return png(fig)


def chart_sensitivity(d) -> io.BytesIO:
    xs = list(range(0, 3001, 25))
    fx = d["fx"]["inr_per_usd"]
    base = [v * fx for v in sensitivity(d, xs)]
    big = [v * fx for v in sensitivity(d, xs, sql_hour=d["prices"]["sql_g1_small_hour"])]
    cap = d["app"]["courts"] * d["app"]["slots_per_court_per_day"]
    be = break_even_bookings(d)
    fig, ax = figure(2.9)
    ax.plot(xs, base, color=BLUE, lw=2, label="db-f1-micro (today)")
    ax.plot(xs, big, color=ORANGE, lw=2, label="if moved to db-g1-small")
    ax.axvline(cap, color=MUTED, lw=1, ls="--")
    ax.text(cap + 30, max(big) * 0.97, f"All 18 courts full:\n{cap} bookings a day", fontsize=8, color=MUTED, va="top")
    ax.axvline(be, color=MUTED, lw=1, ls=":")
    ax.text(be + 30, max(big) * 0.55, f"Cloud Run leaves its\nfree tier at about\n{be:,.0f} bookings a day", fontsize=8,
            color=MUTED, va="top")
    ax.set_ylim(0, max(big) * 1.08)
    inr_axis(ax), inr_axis(ax, "x")
    ax.set_xlabel("Bookings per day (30-day teaching month, Expected behaviour)")
    ax.set_ylabel("INR per month, before GST")
    ax.set_title("Sensitivity: monthly cost vs daily bookings")
    ax.legend(loc="lower right", fontsize=8.5)
    return png(fig)


def chart_spendcap(d, res) -> io.BytesIO:
    months = d["calendar"]["months"]
    fig, ax = figure(2.7)
    x = range(12)
    for n, rows in res.items():
        ax.plot(x, [inr(d, r["run_gross"]) for r in rows], color=SCEN_COLOURS[n], lw=2, marker="o", ms=4, label=n)
    capv = d["spend_cap_inr"]
    ax.axhline(capv, color=CRIT, lw=1.5, ls="--", label=f"Spend cap INR {capv}: Cloud Run is paused above it")
    ax.set_xticks(list(x), months)
    inr_axis(ax)
    ax.set_ylim(0, max(inr(d, r["run_gross"]) for rows in res.values() for r in rows) * 1.2)
    ax.set_ylabel("INR per month")
    ax.set_title("Cloud Run usage counted by the Firebase spend cap (before the free tier)")
    ax.legend(loc="upper center", ncol=2, fontsize=8.5, bbox_to_anchor=(0.5, -0.1))
    return png(fig)


# --------------------------------------------------------------------------------------- PDF


def usd(x: float) -> str:
    """A price without scientific notation (0.000024, 0.4, 0.0126)."""
    return f"{x:.7f}".rstrip("0").rstrip(".")


def build_pdf(d: dict, res: dict, sm: dict, out: Path) -> None:
    style()
    ss = getSampleStyleSheet()
    body = ParagraphStyle("body", parent=ss["BodyText"], fontName="Helvetica", fontSize=9, leading=12.2, textColor=TEXT)
    small = ParagraphStyle("small", parent=body, fontSize=7.8, leading=10, textColor=MUTED, spaceBefore=2)
    cell = ParagraphStyle("cell", parent=body, fontSize=7.8, leading=9.6)
    h1 = ParagraphStyle("h1", parent=ss["Title"], fontName="Helvetica-Bold", fontSize=18, leading=22, alignment=TA_LEFT,
                        textColor=TEXT, spaceAfter=2)
    h2 = ParagraphStyle("h2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=12, leading=15,
                        textColor=TEXT, spaceBefore=6, spaceAfter=4)
    sub = ParagraphStyle("sub", parent=body, fontSize=9.5, textColor=MUTED, spaceAfter=8)
    bullet = ParagraphStyle("bullet", parent=body, leftIndent=10, bulletIndent=0, spaceAfter=2)
    t_label = ParagraphStyle("tl", parent=body, fontSize=7.8, leading=10, textColor=MUTED)
    t_value = ParagraphStyle("tv", parent=body, fontName="Helvetica-Bold", fontSize=15, leading=19)
    t_note = ParagraphStyle("tn", parent=body, fontSize=7.4, leading=9.4, textColor=MUTED)
    fx, gst = d["fx"]["inr_per_usd"], d["gst_rate"]
    W = A4[0] - 3.6 * cm
    exp = sm["Expected"]
    a, m, p = d["app"], d["measured"], d["prices"]
    cap_day = a["courts"] * a["slots_per_court_per_day"]
    meta = d["meta"]

    def table(data, widths, header=True, align_right_from=1, font=8):
        t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
        st = [
            ("FONT", (0, 0), (-1, -1), "Helvetica", font),
            ("TEXTCOLOR", (0, 0), (-1, -1), colors.HexColor(TEXT)),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#d9d9d9")),
            ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
            ("ALIGN", (align_right_from, 0), (-1, -1), "RIGHT"),
        ]
        if header:
            st += [("FONT", (0, 0), (-1, 0), "Helvetica-Bold", font),
                   ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef4fc")),
                   ("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.HexColor(BLUE))]
        t.setStyle(TableStyle(st))
        return t

    def bold_last(t, n_rows, font=8):
        t.setStyle(TableStyle([("FONT", (0, n_rows - 1), (-1, n_rows - 1), "Helvetica-Bold", font)]))
        return t

    def img(buf):
        im = Image(buf)
        im.drawHeight = W * im.imageHeight / im.imageWidth
        im.drawWidth = W
        return im

    story = []
    # ---- page 1: summary
    story += [Paragraph("Ahmedabad University Sports Booking: cloud cost model 2027", h1),
              Paragraph("Firebase Hosting, Cloud Run and Cloud SQL in Mumbai (asia-south1), Google Cloud project "
                        "sportsbooking-ahduni. Concise version of docs/07-operations/cost-model.md.", sub)]
    story.append(table([["Document ID", "Version", "Status", "Prices and usage read on", "Exchange rate"],
                        [meta["doc_id"], meta["version"], "Current", meta["date"],
                         f"INR {fx} per USD (FBIL, {d['fx']['date']})"]],
                       [3.0 * cm, 1.6 * cm, 1.6 * cm, 4.0 * cm, W - 10.2 * cm], align_right_from=9))
    story.append(Spacer(1, 10))

    tiles = [
        ("Fixed cost", fmt_inr(exp["fixed_month_inr"]), "a month, paid even with no users"),
        ("Variable cost", f"INR {sm['Low']['variable_month_inr']:,.0f} to {sm['Peak']['variable_month_inr']:,.0f}",
         "a month on average, Low to Peak"),
        ("Expected year 2027", fmt_inr(exp["year_inr"]), f"{fmt_inr(exp['year_inr_gst'])} with {gst:.0%} GST"),
        ("Cost per booking", f"INR {exp['per_booking_inr']:,.2f}", "Expected scenario"),
    ]
    tile_tbl = Table([[[Paragraph(x, t_label), Paragraph(y, t_value), Paragraph(z, t_note)] for x, y, z in tiles]],
                     colWidths=[W / 4] * 4)
    tile_tbl.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#d0d7e2")),
                                  ("INNERGRID", (0, 0), (-1, -1), 0.6, colors.HexColor("#d0d7e2")),
                                  ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f7f9fc")),
                                  ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                  ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                                  ("LEFTPADDING", (0, 0), (-1, -1), 7)]))
    story += [tile_tbl, Spacer(1, 6), Paragraph("Summary by scenario (INR before GST unless marked)", h2)]
    rows = [
        ["Students signed up (of 3,924)"] + [f"{sm[n]['users']:,.0f}" for n in sm],
        ["Court slots booked in a teaching month"] + [f"{d['scenarios'][n]['occupancy']:.0%}" for n in sm],
        ["Bookings a day in a busy month"] + [f"{sm[n]['busy_bookings_day']:,.0f}" for n in sm],
        ["Fixed cost a month"] + [f"{sm[n]['fixed_month_inr']:,.0f}" for n in sm],
        ["Variable cost a month (average / highest month)"]
        + [f"{sm[n]['variable_month_inr']:,.0f} / {sm[n]['variable_max_inr']:,.0f}" for n in sm],
        ["Monthly bill (cheapest to dearest month)"] + [f"{sm[n]['month_min_inr']:,.0f} to {sm[n]['month_max_inr']:,.0f}" for n in sm],
        ["Year 2027"] + [f"{sm[n]['year_inr']:,.0f}" for n in sm],
        [f"Year 2027 with {gst:.0%} GST"] + [f"{sm[n]['year_inr_gst']:,.0f}" for n in sm],
        ["Year 2027 in USD (list price)"] + [f"USD {sm[n]['year_usd']:,.0f}" for n in sm],
        ["Cost per booking"] + [f"{sm[n]['per_booking_inr']:,.2f}" for n in sm],
    ]
    story.append(table([["", "Low", "Expected", "Peak"]] + rows, [7.4 * cm] + [(W - 7.4 * cm) / 3] * 3))
    story.append(Paragraph(" ".join(f"<b>{n}:</b> {s['label']}." for n, s in d["scenarios"].items()), small))
    story += [Spacer(1, 4), Paragraph("What this means", h2)]
    be = break_even_bookings(d)
    sql_share = sum(v for k, v in res["Expected"][0]["fixed"].items() if "Cloud SQL" in k) / res["Expected"][0]["total_usd"]
    pts = [
        f"<b>The bill is almost all fixed.</b> Cloud SQL (db-f1-micro, 10 GiB SSD, backups) is about {sql_share:.0%} of it. "
        "It runs all month whether or not anyone books, and db-f1-micro is already the smallest Cloud SQL tier.",
        "<b>Use costs almost nothing.</b> Cloud Run, Hosting, logging and builds stay inside Google's monthly free tiers "
        f"even when all {a['courts']} courts are booked every hour. Cloud Run would leave its free tier at about "
        f"{be:,.0f} bookings a day, {be / cap_day:.1f} times what the courts can hold.",
        f"<b>The real risk is an outage, not the bill.</b> A Firebase-generated spend cap of INR {d['spend_cap_inr']} on "
        f"Cloud Run paused the app on 20 Dec 2026 and was lifted for December only. Counted before the free tier, the "
        f"Expected scenario uses about INR {exp['run_gross_jan_inr']:,.0f} of Cloud Run in January. Raise or remove the "
        "cap before 1 January 2027.",
        f"<b>Allow at least INR 1,500 a month</b> on the payment mandate: the dearest month is about "
        f"INR {exp['month_max_inr'] * (1 + gst):,.0f} with {gst:.0%} GST (Expected), "
        f"INR {sm['Peak']['month_max_inr'] * (1 + gst):,.0f} at Peak.",
    ]
    story += [Paragraph(t, bullet, bulletText="\u2022") for t in pts]
    story.append(PageBreak())

    # ---- page 2: fixed vs variable
    story += [Paragraph("1. Fixed and variable cost", h2), img(chart_fixed_variable(d, sm)), Spacer(1, 12),
              img(chart_fixed_pie(d, res))]
    agg: dict[str, float] = {}
    for r in res["Expected"]:
        for k, v in r["fixed"].items():
            agg[k] = agg.get(k, 0) + v / 12
    basis = {
        "Cloud SQL instance (db-f1-micro)": f"USD {usd(p['sql_f1_micro_hour'])} an hour, all month",
        "Cloud SQL SSD storage (10 GiB)": f"USD {usd(p['sql_ssd_gib_month'])} per GiB-month; 10 GiB is the minimum",
        "Cloud SQL backups": f"14 daily backups and 7 days of logs, about {m['sql_backup_gib']} GiB (estimate)",
        "Secret Manager": f"{m['secret_active_versions']} active versions, {p['secret_free_versions']} free",
        "Artifact Registry": f"about {m['ar_gib_steady']} GiB of images kept, {p['ar_free_gib']} GiB free",
        "Cloud Scheduler": f"{m['scheduler_jobs']} job, {p['scheduler_free_jobs']} free",
        "Cloud Storage (build buckets)": "about 20 MB",
    }
    ftab = [["Fixed item (always on)", "Basis", "USD / month", "INR / month"]]
    ftab += [[k, basis[k], f"{v:,.2f}", f"{v * fx:,.0f}"] for k, v in agg.items()]
    ftab.append(["Total fixed", "", f"{sum(agg.values()):,.2f}", f"{sum(agg.values()) * fx:,.0f}"])
    story += [Spacer(1, 4), bold_last(table(ftab, [5.0 * cm, 7.3 * cm, 2.4 * cm, W - 14.7 * cm], align_right_from=2), len(ftab))]
    vkeys = list(res["Expected"][0]["variable"])
    vtab = [["Variable item (highest month, INR)", "Low", "Expected", "Peak"]]
    vtab += [[k] + [f"{max(r['variable'][k] for r in res[n]) * fx:,.0f}" for n in res] for k in vkeys]
    story += [Spacer(1, 8), table(vtab, [8.4 * cm] + [(W - 8.4 * cm) / 3] * 3),
              Paragraph(f"Cloud Run is billed only above its free tier (2 million requests, 180,000 vCPU-seconds, "
                        f"360,000 GiB-seconds a month); egress from Mumbai is USD {usd(p['egress_per_gib'])} per GiB with no "
                        f"free allowance; Hosting is free up to 10 GB a month. Emails go through Gmail SMTP at no charge "
                        f"(limit {a['gmail_daily_limit']} a day).", small)]
    story.append(PageBreak())

    # ---- page 3: monthly
    story += [Paragraph("2. Month by month, 2027", h2), img(chart_monthly(d, res))]
    mt = [["Month", "Academic calendar", "Low", "Expected", "Peak", "Expected + GST"]]
    for i, mname in enumerate(d["calendar"]["months"]):
        mt.append([f"{mname} {meta['year']}", Paragraph(d["calendar"]["why"][i], cell)]
                  + [f"{inr(d, res[n][i]['total_usd']):,.0f}" for n in res]
                  + [f"{inr(d, res['Expected'][i]['total_usd']) * (1 + gst):,.0f}"])
    mt.append(["Year", ""] + [f"{sm[n]['year_inr']:,.0f}" for n in sm] + [f"{exp['year_inr_gst']:,.0f}"])
    story += [Spacer(1, 4), bold_last(table(mt, [1.9 * cm, 6.3 * cm, 2.0 * cm, 2.0 * cm, 2.0 * cm, W - 14.2 * cm],
                                            align_right_from=2, font=7.8), len(mt), 7.8),
              Paragraph("INR before GST unless marked. Activity follows Ahmedabad University's 2025-26 academic calendar, "
                        "assumed to repeat in 2026-27 and 2027-28.", small)]
    story.append(PageBreak())

    # ---- page 4: spend cap and unit cost
    story += [Paragraph("3. The spend cap and the free tier", h2), img(chart_spendcap(d, res)),
              Paragraph(f"The every-minute wake-up alone uses about INR {exp['tick_gross_inr']:,.0f} a month of Cloud Run "
                        "before the free tier (44,640 requests in a 31-day month, about 0.2 s each). It costs nothing on the "
                        "bill, because the free tier is taken off afterwards, but a cap that counts usage before the free "
                        "tier sees it. Whether the cap counts before or after the free tier is recorded from 20 Dec 2026 "
                        "and could not be re-read here (no billing-account access).", small),
              Spacer(1, 8), Paragraph("4. Cost per booking and per student", h2), img(chart_unit(d, sm)),
              Paragraph("Because the cost is fixed, it falls per booking as use grows: busy courts are cheaper per game.", small)]
    story.append(PageBreak())

    # ---- page 5: sensitivity and optimisation
    story += [Paragraph("5. Sensitivity", h2), img(chart_sensitivity(d)),
              Paragraph(f"The courts cap bookings at {a['courts']} x {a['slots_per_court_per_day']} = {cap_day} a day, so "
                        "use cannot push the bill far. The orange line is the one step to plan for: a bigger database "
                        "tier if db-f1-micro (0.6 GB memory) becomes slow.", small),
              Spacer(1, 6), Paragraph("6. Optimisation, ranked", h2)]
    ot = [["#", "Action", "Saves a month", "Risk", "Verdict"]]
    for i, o in enumerate(optimisations(d), 1):
        ot.append([str(i), Paragraph(o["action"], cell), Paragraph(o["saves"], cell), Paragraph(o["risk"], cell),
                   Paragraph(o["do"], cell)])
    story.append(table(ot, [0.6 * cm, 7.9 * cm, 3.5 * cm, 3.0 * cm, W - 15.0 * cm], align_right_from=9, font=7.8))
    story.append(Paragraph("Already done: scale to zero with no always-on worker (ADR-016), 2 images kept, WebP images, one "
                           "summary request instead of ten on the Book page, no polling in hidden tabs, 30-day log retention.",
                           small))
    story.append(PageBreak())

    # ---- page 6: assumptions and sources
    story.append(Paragraph("7. Assumptions and pricing basis", h2))
    facts = [
        f"<b>Students:</b> {d['students']['total']:,} at Ahmedabad University ({d['students']['note']}) [S12]. "
        "Expected assumes half of them sign up, as the product owner suggested.",
        f"<b>Courts:</b> {a['courts']} whole courts in 9 sports, 08:00 to 21:00 in 60-minute slots, booked on the day: "
        f"{cap_day} bookings a day at most (backend/app/seed/courts.py and the system settings defaults).",
        f"<b>Requests:</b> {a['requests_per_student_session']} API requests per student visit (Book page 5, the board polled "
        f"every 15 s, booking, My bookings); {a['staff_requests_per_screen_hour']} an hour per open staff screen (Today every "
        "15 s, ID-check count every 30 s); 1,440 wake-ups a day. Visits per booking: Low 2, Expected 2.5, Peak 4.",
        f"<b>Measured on the live project, 22 Dec 2026:</b> {m['tick_billable_s']} s billed per wake-up, about "
        f"{m['user_request_billable_s']} s per user request, {m['api_response_kb']} KB sent per API answer, "
        f"{m['sql_data_gb_used'] * 1000:.0f} MB of data in Cloud SQL, {m['ar_gib']} GB of images, "
        f"{m['secret_active_versions']} active secret versions.",
        f"<b>Web app:</b> {a['first_visit_mb']} MB on a first visit, {a['update_mb_per_deploy']} MB per device after each of "
        f"{a['deploys_per_month']} deploys a month; ID photos {a['id_photo_mb_per_student']} MB per student (two sides, WebP).",
        "<b>Not included:</b> a custom domain, Google Workspace, and any change of email sender. List prices; an INR billing "
        "account is charged at Google's own exchange rate. The public IPv4 address of a running Cloud SQL instance is "
        "taken as free (Google lists a charge only while the instance is idle).",
        f"<b>Tax:</b> Google Cloud India adds {gst:.0%} GST for Indian billing addresses [S11]; a GST-registered payer may "
        "claim it back as input tax credit (ask the University's accountant).",
    ]
    story += [Paragraph(t, bullet, bulletText="\u2022") for t in facts]
    story.append(Spacer(1, 4))
    pt = [["Price (USD, Mumbai, no GST)", "Value", "Free each month", "Source"]]
    pt += [
        ["Cloud Run CPU / memory (request-based)", f"{usd(p['run_vcpu_s'])} per vCPU-s / {usd(p['run_gib_s'])} per GiB-s",
         "180,000 vCPU-s, 360,000 GiB-s", "S1"],
        ["Cloud Run requests", f"{usd(p['run_per_million_requests'])} per million", "2 million", "S1"],
        ["Internet egress from Mumbai", f"{usd(p['egress_per_gib'])} per GiB", "none in Asia", "S9"],
        ["Cloud SQL db-f1-micro / db-g1-small", f"{usd(p['sql_f1_micro_hour'])} / {usd(p['sql_g1_small_hour'])} an hour", "-", "S2"],
        ["Cloud SQL SSD / HDD / backups",
         f"{usd(p['sql_ssd_gib_month'])} / {usd(p['sql_hdd_gib_month'])} / {usd(p['sql_backup_gib_month'])} per GiB-month", "-", "S2"],
        ["Cloud Storage Standard (Mumbai)", f"{usd(p['gcs_standard_gib_month'])} per GiB-month", "5 GB in US regions only", "S3"],
        ["Secret Manager", f"{usd(p['secret_version_month'])} per active version", "6 versions, 10,000 accesses", "S4"],
        ["Cloud Scheduler", f"{usd(p['scheduler_job_month'])} per job", "3 jobs", "S5"],
        ["Artifact Registry", f"{usd(p['ar_gib_month'])} per GiB-month", "0.5 GiB", "S6"],
        ["Firebase Hosting transfer", f"{usd(p['hosting_gb'])} per GB", "10 GB (360 MB a day)", "S7"],
        ["Cloud Logging", f"{usd(p['logging_gib'])} per GiB", "50 GiB", "S8"],
        ["Cloud Build", f"{usd(p['build_minute'])} per minute", "2,500 minutes", "S9"],
    ]
    story.append(table(pt, [5.6 * cm, 5.6 * cm, 4.6 * cm, W - 15.8 * cm], align_right_from=9, font=7.6))
    story.append(Paragraph("Free tiers for Cloud Run, Secret Manager, Scheduler, Artifact Registry and Cloud Build are per "
                           "billing account: other projects on the same account share them.", small))
    story.append(Paragraph("Sources (read on 22 Dec 2026)", h2))
    story += [Paragraph(f"[{k}] {v}", small) for k, v in d["sources"].items()]

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor(MUTED))
        canvas.drawString(1.8 * cm, 1.0 * cm,
                          f"{meta['doc_id']} v{meta['version']}  |  Ahmedabad University Sports Booking cost model  |  {meta['date']}")
        canvas.drawRightString(A4[0] - 1.8 * cm, 1.0 * cm, f"Page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(str(out), pagesize=A4, leftMargin=1.8 * cm, rightMargin=1.8 * cm, topMargin=1.4 * cm,
                            bottomMargin=1.6 * cm, title="Ahmedabad University Sports Booking: cloud cost model 2027",
                            author="Sports Booking team", subject="Cloud cost model")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


# --------------------------------------------------------------------------------------- markdown


def markdown(d: dict, res: dict, sm: dict) -> str:
    fx, gst = d["fx"]["inr_per_usd"], d["gst_rate"]
    out = ["### Summary", "", "| | Low | Expected | Peak |", "|---|---|---|---|"]
    lines = [
        ("Students signed up (of 3,924)", lambda s: f"{s['users']:,.0f}"),
        ("Bookings a day in a busy month", lambda s: f"{s['busy_bookings_day']:,.0f}"),
        ("Fixed cost a month", lambda s: f"INR {s['fixed_month_inr']:,.0f}"),
        ("Variable cost a month, average (highest)", lambda s: f"INR {s['variable_month_inr']:,.0f} ({s['variable_max_inr']:,.0f})"),
        ("Monthly bill, lowest to highest month", lambda s: f"INR {s['month_min_inr']:,.0f} to {s['month_max_inr']:,.0f}"),
        ("Year 2027", lambda s: f"INR {s['year_inr']:,.0f} (USD {s['year_usd']:,.0f})"),
        (f"Year 2027 with {gst:.0%} GST", lambda s: f"INR {s['year_inr_gst']:,.0f}"),
        ("Cost per booking", lambda s: f"INR {s['per_booking_inr']:,.2f}"),
        ("Cost per signed-up student a month", lambda s: f"INR {s['per_user_month_inr']:,.2f}"),
        ("Cloud Run usage before the free tier, highest month", lambda s: f"INR {s['run_gross_max_inr']:,.0f}"),
    ]
    for label, f in lines:
        out.append(f"| {label} | " + " | ".join(f(sm[n]) for n in sm) + " |")
    out += ["", "### Fixed", "", "| Item | USD a month | INR a month |", "|---|---|---|"]
    agg: dict[str, float] = {}
    for r in res["Expected"]:
        for k, v in r["fixed"].items():
            agg[k] = agg.get(k, 0) + v / 12
    for k, v in agg.items():
        out.append(f"| {k} | {v:,.2f} | {v * fx:,.0f} |")
    out.append(f"| **Total** | **{sum(agg.values()):,.2f}** | **{sum(agg.values()) * fx:,.0f}** |")
    out += ["", "### Variable (highest month per scenario, INR)", "", "| Item | Low | Expected | Peak |", "|---|---|---|---|"]
    keys = list(res["Expected"][0]["variable"])
    for k in keys:
        out.append(f"| {k} | " + " | ".join(f"{max(r['variable'][k] for r in res[n]) * fx:,.0f}" for n in res) + " |")
    out += ["", "### Usage (highest month)", "", "| Quantity | Low | Expected | Peak | Free each month |", "|---|---|---|---|---|"]
    out.append("| Cloud Run requests | " + " | ".join(f"{sm[n]['requests_max']:,.0f}" for n in sm) + " | 2,000,000 |")
    out.append("| Cloud Run vCPU-seconds | " + " | ".join(f"{sm[n]['vcpu_max']:,.0f}" for n in sm) + " | 180,000 |")
    out.append("| Hosting transfer, GB | " + " | ".join(f"{sm[n]['hosting_max']:,.1f}" for n in sm) + " | 10 |")
    out.append("| Emails | " + " | ".join(f"{sm[n]['emails_max_month']:,.0f}" for n in sm) + " | 400 a day (Gmail) |")
    out += ["", "### Month by month (INR before GST)", "", "| Month | Low | Expected | Peak | Expected with GST | Expected bookings |",
            "|---|---|---|---|---|---|"]
    for i, mname in enumerate(d["calendar"]["months"]):
        out.append(f"| {mname} | " + " | ".join(f"{inr(d, res[n][i]['total_usd']):,.0f}" for n in res)
                   + f" | {inr(d, res['Expected'][i]['total_usd']) * (1 + gst):,.0f} | {res['Expected'][i]['bookings']:,.0f} |")
    out.append("| **Year** | " + " | ".join(f"**{sm[n]['year_inr']:,.0f}**" for n in sm)
               + f" | **{sm['Expected']['year_inr_gst']:,.0f}** | **{sm['Expected']['bookings_year']:,.0f}** |")
    out += ["", "### Optimisation", "", "| # | Action | Saves a month | Risk | Verdict |", "|---|---|---|---|---|"]
    for i, o in enumerate(optimisations(d), 1):
        out.append(f"| {i} | {o['action']} | {o['saves']} | {o['risk']} | {o['do']} |")
    out += ["", f"Break-even: Cloud Run leaves its free tier at about {break_even_bookings(d):,.0f} bookings a day.",
            f"Wake-up alone, before free tier: INR {sm['Expected']['tick_gross_inr']:,.1f} a month."]
    return "\n".join(out)


def render_png(pdf: Path, outdir: Path) -> None:
    import pypdfium2 as pdfium

    outdir.mkdir(parents=True, exist_ok=True)
    doc = pdfium.PdfDocument(str(pdf))
    for i in range(len(doc)):
        doc[i].render(scale=1.6).to_pil().save(outdir / f"page-{i + 1}.png")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--markdown", action="store_true", help="print the Markdown tables")
    ap.add_argument("--png", metavar="DIR", help="render each page of the PDF to DIR/page-N.png")
    ap.add_argument("--out", default=str(OUT), help="PDF path (default: docs/07-operations/cost-model.pdf)")
    args = ap.parse_args()
    d = load()
    res = run_model(d)
    sm = summary(d, res)
    build_pdf(d, res, sm, Path(args.out))
    print(f"wrote {args.out}")
    if args.markdown:
        print(markdown(d, res, sm))
    if args.png:
        render_png(Path(args.out), Path(args.png))


if __name__ == "__main__":
    main()
