# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Primary users: the product owner and a pilot group of 5-10 university students attending offline lectures.
- They use Sotto on an Android phone in Chrome during a lecture, and sometimes on a laptop in Chrome or Edge. Safari iOS and Firefox are best-effort.
- Job: follow a lecture and get a short, usable answer to a question the lecturer or the student raises, without leaving the page or taking notes by hand.
- The pilot is invite-only through Cloudflare Access while the product is being tested. Inside it, pilot students sign in with Google and get a Sotto account; there is no separate password sign-up.

## Product Purpose

Sotto listens to a live lecture, shows a transcript, and answers a student's question from the lecture context, transcript, and uploaded materials. It exists to validate whether students will use a lecture assistant regularly. Pilot success means useful answers in 60-70% of cases and repeat use on later lectures.

## Positioning

A quiet, browser-only lecture companion that turns live speech and the student's own materials into a short answer within seconds, without storing lecture audio and without a paid AI stack. The mechanism combines live ASR, a lecture session that survives pause and reload, uploaded slides or board photos, and a context-aware answer on one screen.

## Operating Context

- Offline classroom lectures with audible speech. The phone or laptop microphone is the only audio source; online lecture audio and system sound are out of scope until later.
- Sessions last up to 4 hours, with a target answer latency of 2-5 seconds after a question.
- The student keeps the tab active and the screen on. Android Chrome can suspend microphone capture when the tab is hidden or the phone is locked.
- Lecture materials are PDF, PPTX, DOCX, TXT, or MD documents, or board photos (JPEG, PNG, WebP, GIF), uploaded before or during a lecture.
- A student may type a question, let the app answer a detected spoken question automatically, or pick from a list of unanswered questions.
- The pilot is protected by Cloudflare Access email OTP, with a service token for automation. The public hostname is https://sotto.xjoyken.dev. Cloudflare Access is a temporary outer gate; the app itself requires a Google session for the lecture workspace and API.
- The owner operates the deployment manually on the Mac fallback until Oracle Cloud access arrives. Oracle Always Free then becomes the primary host behind the same Cloudflare Tunnel; the Mac remains the fallback.

## Capabilities and Constraints

- Free tier only for the pilot: Groq Whisper ASR and Gemini Flash answers. No paid provider until demand is confirmed.
- Audio is never written to disk. Transcript, session context, materials, and answers live in server memory. One hour of inactivity expires a session; reset clears it; a deploy or restart drops it (ADR-0001).
- One transient preview file per PDF, PPTX, or DOCX conversion exists for seconds and is deleted immediately (ADR-0002).
- Materials: 10 files, 50 MB per file, and 150 MB per session. Photos are downscaled to 1920 px JPEG at quality 0.85. Previews use headless LibreOffice and degrade gracefully when it is absent.
- Sessions support restore after pause, disconnect, or reload, replay final transcript lines and answer history, and keep lecture context and materials.
- Answers never refuse for lack of context. A general answer starts with the marker «НЕТ ДАННЫХ ЛЕКЦИИ:» and carries the «Общий ответ» badge.
- Russian is the interface language for convenience. English can be added now as the next language; other languages can follow. The interface is Russian-first, not Russian-only by principle.
- Accounts use Google sign-in. Users are stored in SQLite, a lecture session belongs to the user who created it, and the API and WebSocket require a login session. Only one answer streams per session. Several pilot students use separate accounts and sessions.
- The subscriptions page is public and shows Free, Pro, Team, and Group. Prices, checkout, Team membership, and Group lecture sharing are not implemented yet.
- Session persistence beyond a process restart is a confirmed requirement, not yet implemented for lecture data. User accounts persist in SQLite; the lecture session store is still in memory from ADR-0001, and the persistence mechanism is open.
- Pilot-stage choices are not permanent commitments. Paid providers come later, after the pilot confirms demand. Oracle Cloud Always Free replaces the Mac fallback once access arrives, and the Mac remains the working deployment until then.
- Open decisions: tariff prices and billing, Team membership and Group lecture mechanics, the persistence mechanism for lecture sessions, the exact trigger and provider for the paid transition, and the English rollout schedule.

## Brand Commitments

- The product name is Sotto. No logo, trademark, or external brand assets exist yet.
- The interface speaks Russian in a plain, calm, practical voice. English is the next interface language. Answer copy is short and direct, with no refusals and no lecturing tone.
- The incumbent visual world is recorded in DESIGN.md and is not redefined here.

## Evidence on Hand

- A working browser app and API with Google accounts, user-owned lecture sessions, the full microphone, transcript, answer, materials, and session flow, plus a public subscriptions page.
- Committed specs and tickets under `.scratch/`, ADRs under `docs/adr/`, run and deploy instructions in `README.md`, canonical Russian terms in `GLOSSARY.md`, and the visual system in `DESIGN.md`.
- A live deployment at https://sotto.xjoyken.dev with public smoke checks for health, SPA, and the WebSocket auth gate.
- No real student testimonials, usage metrics, retention data, or completed 90-minute and noisy-room lecture results yet. Future work must not invent them.

## Product Principles

1. Answer in the moment: a short answer must be ready while the lecture is still moving, not after it ends.
2. Lecture first, general knowledge second: use the transcript, context, and materials; when they do not cover a question, mark the answer instead of refusing.
3. Privacy by default: never persist lecture audio, and let session data expire.
4. Free until proven: stay inside free tiers and keep provider seams replaceable until pilot demand is confirmed.
5. One calm surface on phone and desktop: browser-first, Russian-first, touch-safe, with the lecture and the answer in one view.

## Accessibility & Inclusion

- Android Chrome is the primary mobile target. Desktop Chrome and Edge are the primary desktop targets.
- Controls meet a 44 px touch target (`min-h-11`), the layout respects safe-area insets, long text wraps instead of scrolling horizontally, and interactive controls are reachable by keyboard.
- No formal accessibility standard (WCAG level) has been committed yet.
