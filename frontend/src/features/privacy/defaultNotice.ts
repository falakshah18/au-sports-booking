/**
 * The built-in privacy notice (#103): shown until a Super admin publishes one from Privacy notice
 * (`/admin/privacy`), and the text their editor starts from. Plain text with a light structure
 * (`NoticeBody` renders it, never as HTML): a line starting `## ` is a heading, a line starting
 * `- ` is a bullet, and a blank line separates paragraphs.
 *
 * Contacts are Ahmedabad University's own, checked 21 Dec 2026: the Sports Office email, the
 * University Centre Help Desk number and the sports rules from the Sports Handbook 2026-27; the
 * Office of the Dean of Students from ahduni.edu.in (Help Desk page); the Grievance Redressal
 * procedure from ahduni.edu.in (Institutional Compliance). Every user is an adult (students are
 * over 18 from their first year), so there is no section for minors.
 *
 * backend/tests/unit/test_privacy_notice.py checks the claims the backend decides (the app's
 * email-record period, cookies, who sees photos, no phone or birth date); keep them in step with
 * docs/07-operations/privacy-and-data.md.
 */

/** When this built-in text was last changed (shown as "Last updated"). */
export const DEFAULT_NOTICE_UPDATED = '2026-12-26';

export const DEFAULT_NOTICE = `## Who we are
The Ahmedabad University Sports Booking app is run by the University's Sports Office, part of the Office of the Dean of Students. It lets students, faculty and staff of the University book the University's sports facilities. The Sports Office decides what personal data the app keeps and why, and this notice explains it.

## What we collect and why
- Your name and your @ahduni.edu.in email address, from your Google sign-in, so we know who is booking.
- Photos of the front and back of your Ahmedabad University ID card. They are used only to verify that you are a current student, faculty or staff member of the University, and for no other purpose. You tick a box to agree before you send them.
- When you agreed to us keeping the photos, and when and which versions of the terms and conditions and of this notice you agreed to.
- Your ID check: whether it was approved and until when, who decided, and the reason if it was rejected or your access was stopped.
- Your bookings: the court, the date and time, and whether you played or cancelled (and why).
- The emails we send you about your bookings and ID check, and a record of what staff did to your account.
- Technical logs of requests to the app, with your account and IP address, kept for a short time to keep the app running safely.

We do not collect your phone number, enrolment number or date of birth. When a student books a court, the app asks your phone or computer for its position, only to check that you are on the campus. We do not save it. Staff are not asked. There is no advertising or analytics tracking, and fonts and icons are served from our own server. The only cookies are the one that keeps you signed in and the one that protects your forms. Both are needed for the app to work, so there is no cookie banner. Google is the only other company involved: it signs you in, and it delivers the emails we send.

## Booking records
The sports facilities are for the University's students and employees only, and misuse or damage of facilities or equipment is dealt with under the University's rules (Sports Handbook). For this reason we keep a record of who booked each court and for which hour. If a facility or piece of equipment is damaged, or an incident is reported, the Sports Office may use these records to find out who was using the court at that time.

## Who can see your data
- Other students never see your name. When you look at a court, you only see whether a time is available or booked, never who booked it.
- Your ID card photos are shown only to the sports office staff who check IDs (Super admins and Admins). They are never shown to other students and are not on any public web address.
- Sports office staff can see your name, email and booking history so they can run the courts.
- Super admins and Admins can also see the activity log of what staff did.

ID card photos are stored as compressed images on a private disk of the University's sports server. Nobody outside the people above can see them.

## How long we keep it
Your ID card photos, name, email and other details are deleted 6 months after your access ends (when your ID check runs out or your access is stopped, and you do not renew). If you renew, the 6 months start again from the next time your access ends.

If your ID is never approved, your details and photos are deleted 6 months after your last upload or rejection (or after your last sign-in, if you never sent photos).

Booking records and the staff activity log are kept so the Sports Office can run the facilities and look into incidents. Once your details are deleted, these records are no longer linked to your name or email.

Our app deletes its own record of the emails it sends you after 90 days. Copies kept in the sending mailbox follow the University's email rules. Request logs are kept for 30 days. Backups are encrypted, kept away from the server, and old ones are removed after about 5 weeks, so anything deleted is gone from the backups within that time.

You can ask for your ID card photos to be deleted earlier (see below). Everyone has their ID checked again every 6 months and accepts the terms and conditions again each time.

## Your choices
- See and correct your details: your name and email come from Google. If either is wrong, write to sports@ahduni.edu.in.
- Ask us to delete your ID card photos, or withdraw your consent: write to sports@ahduni.edu.in from your @ahduni.edu.in email, or visit the Sports Office in the Office of the Dean of Students, University Centre, with your University ID card. We aim to act within 7 days and will confirm when it is done.
- What happens then: your photos are deleted and any upcoming bookings are cancelled (you receive an email about them). Copies in encrypted backups are removed within about 5 weeks. To book again, you upload new photos and agree to the terms again.
- Please do not reply to the app's automatic emails, as replies are not read. Write to sports@ahduni.edu.in instead.

## Contact and complaints
Questions and requests: write to sports@ahduni.edu.in, or visit the Sports Office in the Office of the Dean of Students, University Centre. For help with a booking, call the University Centre Help Desk on 079 6191 1001.

Complaints: write to sports@ahduni.edu.in. If you are not satisfied with the response, you can use the University's grievance redressal procedure (https://ahduni.edu.in/institutional-compliance/), and you may complain to the Data Protection Board of India.`;
