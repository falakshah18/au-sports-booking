/* Shared kit for the ideation boards: the app's real data and copy, a phone frame and a board layout.
   Each direction page defines window.DIR = { slug, name, idea, refs, fonts, css, screens: { ... } }
   and calls KIT.render(). Copy is taken from the app (frontend/src) so only the look changes. */
(function () {
  const SPORTS = [
    { id: 'badminton', name: 'Badminton', where: 'University Centre, Level 1', courts: ['Court 1', 'Court 2', 'Court 3', 'Court 4', 'Court 5'], unit: 'courts' },
    { id: 'squash', name: 'Squash', where: 'University Centre', courts: ['Court 1', 'Court 2'], unit: 'courts' },
    { id: 'table-tennis', name: 'Table tennis', where: 'University Centre', courts: ['Table 1', 'Table 2'], unit: 'tables' },
    { id: 'futsal', name: 'Futsal', where: 'University Centre rooftop', courts: ['Court'], unit: 'court' },
    { id: 'football', name: 'Football', where: 'Sports Complex', courts: ['Ground'], unit: 'ground' },
    { id: 'basketball', name: 'Basketball', where: 'Sports Complex', courts: ['Court'], unit: 'court' },
    { id: 'lawn-tennis', name: 'Lawn tennis', where: 'Sports Complex', courts: ['Court 1', 'Court 2'], unit: 'courts' },
    { id: 'pickleball', name: 'Pickleball', where: 'Sports Complex', courts: ['Court 1', 'Court 2'], unit: 'courts' },
    { id: 'cricket', name: 'Cricket nets', where: 'Sports Complex', courts: ['Net 1', 'Net 2'], unit: 'nets' },
    { id: 'volleyball', name: 'Volleyball', where: 'Sports Complex', courts: ['Court 1', 'Court 2'], unit: 'courts' },
  ];
  const HOURS = [16, 17, 18, 19, 20];
  const hh = (h) => `${((h + 11) % 12) + 1}:00`;
  const ampm = (h) => (h < 12 ? 'AM' : 'PM');
  const range = (h) => `${hh(h)} – ${hh(h + 1)} ${ampm(h + 1)}`;
  const short = (h) => `${((h + 11) % 12) + 1} ${ampm(h)}`;
  // state per court per hour: open | full | mine | blocked | past
  const PATTERN = [
    ['past', 'full', 'open', 'open', 'full'],
    ['past', 'open', 'mine', 'open', 'open'],
    ['past', 'full', 'full', 'open', 'open'],
    ['past', 'open', 'full', 'blocked', 'blocked'],
    ['past', 'full', 'open', 'open', 'full'],
  ];
  const LABEL = { open: 'Free', full: 'Booked', mine: 'Yours', blocked: 'Closed', past: 'Over', limit: 'Limit reached' };
  const board = (sport) => sport.courts.map((c, i) => ({ court: c, slots: HOURS.map((h, j) => ({ h, state: PATTERN[i % 5][j] })) }));
  const freeCount = (sport) => board(sport).reduce((n, r) => n + r.slots.filter((s) => s.state === 'open').length, 0);

  const DATA = {
    sports: SPORTS, hours: HOURS, board, freeCount, LABEL, range, short, hh, ampm,
    day: 'Saturday 19 December', dayShort: 'Sat 19 Dec', today: 'Today',
    week: [['Sat', 19], ['Sun', 20], ['Mon', 21], ['Tue', 22], ['Wed', 23], ['Thu', 24], ['Fri', 25]],
    student: { name: 'Aarav Mehta', first: 'Aarav', email: 'aarav.mehta@ahduni.edu.in', initials: 'AM', role: 'Student' },
    booking: { sport: 'Badminton', sportId: 'badminton', court: 'Court 2', h: 18, time: '6:00 – 7:00 PM', where: 'University Centre, Level 1' },
    left: 'You can book 2 more today',
    copy: {
      appName: 'AU Sports', org: 'Ahmedabad University',
      signinTitle: 'Book a court on campus', signinBody: 'Ten sports, one booking app. Reserve the whole court, then invite your friends.',
      google: 'Continue with Google', signinFoot: 'For Ahmedabad University students and staff',
      help: 'Help: Sports office, ground floor, SAC',
      bookTitle: 'Book a court', confirmTitle: 'Book this court?', confirmCta: 'Book the court', notNow: 'Not now',
      whole: 'The whole court, for you and your friends', youreIn: "You're in!", invite: 'Invite friends', done: 'Done',
      inviteLead: "Send this card to the friends you're playing with.", inviteSub: "They don't need to book anything.",
      mine: 'My bookings', upcoming: 'Upcoming', past: 'Past', cancel: 'Cancel', cancelledByOffice: 'Cancelled by office',
      officeNote: 'Court 4 is closed for floor repairs on Sunday.', another: 'Book another time',
      idCheck: 'Your ID check', approved: 'Approved', terms: 'Terms and conditions', signOut: 'Sign out',
      invited: "YOU'RE INVITED TO PLAY", url: 'sports.ahduni.edu.in',
    },
  };

  const css = `
  *{box-sizing:border-box;margin:0;padding:0}
  .kb{background:var(--board-bg,#ECEAE6);color:#1E2222;font-family:'Inter',system-ui,sans-serif;min-height:100vh}
  .kb .wrap{max-width:1720px;margin:0 auto;padding:28px 28px 64px}
  .kb header.top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:16px 48px;align-items:end;padding-bottom:20px;border-bottom:1px solid rgba(0,0,0,.12)}
  .kb .eyebrow{font:600 11px/1 'Inter';letter-spacing:.16em;text-transform:uppercase;color:#6b6b6b}
  .kb h1.dname{font:600 34px/1.05 'Inter';letter-spacing:-.02em;margin-top:8px}
  .kb .idea{max-width:640px;font-size:15px;line-height:1.5;color:#444}
  .kb .meta{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:10px;font-size:12.5px;color:#666}
  .kb .meta b{color:#222;font-weight:600}
  .kb .nav{display:flex;gap:10px;font-size:13px;margin-bottom:16px}
  .kb .nav a{color:#222}
  .kb .row{display:flex;flex-wrap:wrap;gap:28px 24px;margin-top:26px;align-items:flex-start}
  .kb .shot{display:flex;flex-direction:column;align-items:center;gap:10px}
  .kb .cap{font:600 10.5px/1 'Inter';letter-spacing:.14em;text-transform:uppercase;color:#777}
  .kb .phone{width:390px;height:844px;border-radius:44px;overflow:hidden;position:relative;box-shadow:0 0 0 1px rgba(0,0,0,.18),0 30px 60px -30px rgba(0,0,0,.45);isolation:isolate}
  .kb .og{width:1200px;height:630px;overflow:hidden;position:relative}
  .kb .ogw{position:relative;overflow:hidden;border-radius:10px;box-shadow:0 0 0 1px rgba(0,0,0,.14)}
  .kb .ogw>.og{position:absolute;left:0;top:0;transform-origin:0 0}
  .kb .refs{margin-top:34px;border-top:1px solid rgba(0,0,0,.12);padding-top:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
  .kb .refs a{display:block;color:#333;text-decoration:none;font-size:12.5px;line-height:1.35}
  .kb .refs img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;background:#ddd;margin-bottom:6px}
  .kb .why{margin-top:18px;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px 28px;font-size:14px;line-height:1.5;color:#333}
  .kb .why li{list-style:none;padding-left:16px;position:relative}.kb .why li:before{content:'';position:absolute;left:0;top:.6em;width:6px;height:6px;border-radius:50%;background:#801214}
  `;

  function ogw(html, width) {
    const k = width / 1200;
    return `<div class="ogw" style="width:${width}px;height:${630 * k}px"><div class="og" style="transform:scale(${k})">${html}</div></div>`;
  }

  function render() {
    const D = window.DIR;
    document.title = `${D.name} · AU Sports ideation`;
    const st = document.createElement('style'); st.textContent = css + (D.css || ''); document.head.appendChild(st);
    const S = D.screens;
    const order = [['signin', 'Sign in'], ['book', 'Book a court'], ['confirm', 'Book this court?'], ['done', "You're in"], ['mine', 'My bookings'], ['profile', 'Profile']];
    const phones = order.filter(([k]) => S[k]).map(([k, cap]) => `<div class="shot"><div class="phone ${D.slug}">${S[k](DATA)}</div><div class="cap">${cap}</div></div>`).join('');
    const share = S.share ? `<div class="shot" style="align-items:flex-start"><div class="${D.slug}">${ogw(S.share(DATA, DATA.sports[0]), 600)}</div><div class="cap">Share card · link preview</div>
      ${S.share2 ? `<div style="display:flex;gap:16px;flex-wrap:wrap">${['cricket', 'squash'].map((id) => `<div class="${D.slug}">${ogw(S.share(DATA, DATA.sports.find((s) => s.id === id)), 292)}</div>`).join('')}</div>` : ''}</div>` : '';
    document.body.className = 'kb';
    document.body.innerHTML = `<div class="wrap">
      <div class="nav"><a href="../index.html">← All directions</a><span style="color:#999">·</span><a href="../research.html">Research board</a></div>
      <header class="top"><div><div class="eyebrow">Direction ${D.num} · AU Sports student app</div><h1 class="dname">${D.name}</h1></div>
      <div><p class="idea">${D.idea}</p><div class="meta">${(D.meta || []).map(([k, v]) => `<span>${k}: <b>${v}</b></span>`).join('')}</div></div></header>
      ${D.why ? `<ul class="why">${D.why.map((w) => `<li>${w}</li>`).join('')}</ul>` : ''}
      <div class="row">${phones}${share}</div>
      ${D.refs ? `<div class="refs">${D.refs.map((r) => `<a href="${r.url}" target="_blank" rel="noopener">${r.image ? `<img loading="lazy" referrerpolicy="no-referrer" src="${r.image}" alt="">` : ''}${r.title}</a>`).join('')}</div>` : ''}
    </div>`;
  }

  // font-face for every file in fonts/
  const FONTS = {
    'Inter': 'inter.ttf', 'Instrument Serif': 'instrumentserif-regular.ttf', 'Instrument Sans': 'instrumentsans.ttf', 'Fraunces': 'fraunces.ttf',
    'Space Grotesk': 'spacegrotesk.ttf', 'IBM Plex Mono': 'ibmplexmono-regular.ttf', 'JetBrains Mono': 'jetbrainsmono.ttf', 'DM Sans': 'dmsans.ttf',
    'Bricolage Grotesque': 'bricolagegrotesque.ttf', 'Hanken Grotesk': 'hankengrotesk.ttf', 'Bebas Neue': 'bebasneue-regular.ttf',
    'Schibsted Grotesk': 'schibstedgrotesk.ttf', 'Geist': 'geist.ttf', 'Libre Caslon Text': 'librecaslontext.ttf', 'Anek Gujarati': 'anekgujarati.ttf',
    'Familjen Grotesk': 'familjengrotesk.ttf', 'Sora': 'sora.ttf', 'Anton': 'anton.ttf', 'Archivo': 'archivo.ttf', 'Manrope': 'manrope.ttf',
    'Newsreader': 'newsreader.ttf', 'Playfair Display': 'playfair.ttf', 'Source Sans 3': 'sourcesans3.ttf',
  };
  const base = (document.currentScript && document.currentScript.src.replace(/kit\.js.*$/, '')) || './';
  const ff = Object.entries(FONTS).map(([n, f]) => `@font-face{font-family:'${n}';src:url(${base}fonts/${f});font-weight:100 900;font-stretch:50% 200%}`).join('')
    + `@font-face{font-family:'Barlow Condensed';src:url(${base}fonts/barlowcondensed-semibold.ttf);font-weight:600}@font-face{font-family:'Barlow Condensed';src:url(${base}fonts/barlowcondensed-bold.ttf);font-weight:700}@font-face{font-family:'Barlow Condensed';src:url(${base}fonts/barlowcondensed-extrabold.ttf);font-weight:800}`
    + `@font-face{font-family:'IBM Plex Mono';src:url(${base}fonts/ibmplexmono-medium.ttf);font-weight:500}@font-face{font-family:'IBM Plex Mono';src:url(${base}fonts/ibmplexmono-semibold.ttf);font-weight:600}`;
  const fs = document.createElement('style'); fs.textContent = ff; document.head.appendChild(fs);

  const G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.1C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9h12.4c-.5 2.9-2.2 5.3-4.6 7l7.2 5.6c4.2-3.9 7.1-9.7 7.1-17z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.2-5.6c-2 1.4-4.7 2.3-8.7 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
  // Lucide icon paths (ISC licence), stroke icons
  const I = {
    book: '<path d="M8 2v4M16 2v4M3 10h18M12 14v4M10 16h4"/><rect x="3" y="4" width="18" height="18" rx="2"/>',
    mine: '<path d="M8 2v4M16 2v4M3 10h18"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="m9 16 2 2 4-4"/>',
    user: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.7a6 6 0 0 1 10 0"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
    check: '<path d="M20 6 9 17l-5-5"/>', x: '<path d="M18 6 6 18M6 6l12 12"/>', back: '<path d="m15 18-6-6 6-6"/>', next: '<path d="m9 18 6-6-6-6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
    id: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M13 10h5M13 14h3"/>',
    doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M10 13h6M10 17h6"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    whatsapp: '<path d="M3 21l1.6-4.8A9 9 0 1 1 8 19.6z"/>', calplus: '<path d="M8 2v4M16 2v4M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8M3 10h18M19 16v6M16 19h6"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  };
  const ic = (n, s = 20, w = 2) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[n]}</svg>`;
  const status = (color) => `<div style="position:absolute;top:0;left:0;right:0;height:46px;display:flex;justify-content:space-between;align-items:center;padding:4px 30px 0;font:600 15px/1 'Inter',sans-serif;color:${color || 'currentColor'};z-index:20"><span>9:41</span><span style="display:flex;gap:6px;align-items:center"><svg width="18" height="12" viewBox="0 0 18 12"><path fill="currentColor" d="M1 9h2v3H1zM5 6h2v6H5zM9 3h2v9H9zM13 0h2v12h-2z"/></svg><svg width="26" height="12" viewBox="0 0 26 12"><rect x=".5" y=".5" width="22" height="11" rx="3" fill="none" stroke="currentColor" opacity=".5"/><rect x="2" y="2" width="19" height="8" rx="1.6" fill="currentColor"/><path d="M24 4v4" stroke="currentColor" opacity=".5"/></svg></span></div>`;

  window.KIT = { DATA, render, ogw, G, ic, status };
})();
