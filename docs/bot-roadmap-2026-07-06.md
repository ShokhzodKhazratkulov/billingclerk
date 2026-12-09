# Telegram Bot Roadmap — capability audit & expansion plan (2026-07-06)

Deep-dive against https://core.telegram.org/bots/features + logistics-bot
landscape (samirsaci/telegram_transport driver-tracking, tgbotslab courier
bots, Numeo AI dispatch). Verdict: **owner-side surface is ahead of the
landscape** (voice→action, rate-con photo→ledger, one-tap AR buttons, rich
tables) but the bot serves exactly one stakeholder (allowlisted
owner/dispatcher) and uses roughly a third of what Telegram offers. Biggest
untapped value: drivers, then documents-in-chat, then a Mini App.

## What exists today

- Commands: /start /help /today /unbilled /overdue /report /margin /invoice /assign
- NL twins (text + voice) for 8 intents; Gemini vision ingest of rate cons
  (photo/file → load draft).
- Inline buttons on /overdue only (Remind / Mark paid / Snooze 7d).
- Multi-tenant TelegramUser→org map; access = ALLOWED_TELEGRAM_IDS allowlist
  (owner-only; no driver or broker ever sees the bot).
- Bot API 10.1 rich tables (bordered striped since #149), HTML escaping,
  4096 chunking, ProcessedUpdate idempotency ledger, 429 retry.

## Landscape notes

- Driver-tracking bots (samirsaci/telegram_transport): whole product =
  driver check-ins → shipment visibility. Exactly our missing half.
- Courier/rider bots (tgbotslab): parcel status + rider onboarding via deep
  links. Same pattern as our planned driver invites.
- Numeo AI: loadboard hunting + rate negotiation — adjacent, out of
  billing-first scope; our NL/status tier already matches theirs.

## Deliberately NOT chasing

Payments/Stars (US B2B = ACH/checks), games, stickers, paid media,
secretary/business mode, bot-to-bot, guest mode — noise for a TMS.

---

## T1 — polish the owner surface (days, no schema)

1. **/unbilled row actions** — per-row `🧾 Invoice` inline button on the
   rich-table message (overdue got buttons; unbilled says "type /invoice").
2. **Invoice link in chat** — after /invoice (or the row button), reply with
   a deep link to the printable invoice page (`/invoices/<loadId>`); owner
   forwards from Telegram. (True PDF-file sendDocument needs a server-side
   renderer — T2 candidate, not a quick win.)
3. **Deep links everywhere a report truncates** — "…and N more" links the
   filtered dashboard view instead of dead-ending.
4. **Pagination** — `Next 15 →` callback button on capped tables
   (rich messages support reply_markup; verified in Bot API types).
5. **/today with `<details>`** — collapsible rich-message sections
   (overdue / unbilled / stuck), tap what you care about.
6. **Draft streaming** — sendRichMessageDraft "working…" preview while the
   NL/voice pipeline runs (drafts are ephemeral 30s previews; final
   sendRichMessage persists).
7. **/settings** — Telegram-convention third global command: digest on/off
   toggle (AppConfig-keyed per org, cron respects it).

## T2 — the driver stakeholder (1–2 wks; feeds Phase 1a delivery-gap + 1b eBOL)

- Deep-link invites `t.me/<bot>?start=<token>` from the Drivers page;
  TelegramUser gains a role (owner | driver).
- /myloads — assigned loads, pickup/delivery, addresses.
- Delivered tap → server-enforced status flip (C-2 lens) → owner notified.
- POD/BOL photo from driver chat → attach to load (C-7 idempotent write).
- /settlement — latest statement (PDF via sendDocument once renderer exists)
  + deduction breakdown.
- request_location keyboard button — one-tap ETA check-in.
- Invoice PDF renderer (headless/react-pdf) shared by web print + bot sends.

## T3 — strategic

- **Mini App**: Phase 6 made the TMS mobile-responsive; a Launch-app button
  opens it inside Telegram. One real cost: initData→Clerk auth bridge.
- **Inline mode**: owner types `@bot load 4412` inside a broker chat →
  status/invoice card posted without leaving the chat (sender-side
  allowlist keeps it safe).
- **Ops group mode**: bot in dispatcher+drivers group (privacy mode on).

## Guardrails for all tiers

Every driver-visible state server-enforced (C-2); all new writes idempotent
under Telegram re-delivery (C-7, ProcessedUpdate pattern); any new table
RLS'd (C-1, rls-coverage.test.ts); money only via money.ts (C-5); render
every NEW output surface to a real client before calling it shipped
(D-UI 2026-07-06 lesson).
