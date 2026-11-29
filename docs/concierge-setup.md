# Email concierge: setting it up

Members email **info@linkup.golf** with a question and get an answer by email
in a minute or so. This page covers the setup outside the code. How it works
is in `CLAUDE.md` under "Email Concierge", and why it works that way is in
`docs/decisions.md`.

Nothing changes for you in Gmail. Every email still lands in the info@ inbox
as it does today. The concierge gets a copy.

## What you need

- An Anthropic API key (console.anthropic.com → API keys).
- Access to Resend, the Google Workspace admin console, Vercel and Supabase.

## 1. Run the database change

In Supabase → SQL editor, run
`supabase/migrations/20261129000002_concierge_messages.sql`. Run it on staging
first, then on production when you release. It only adds a table.

## 2. Turn on receiving in Resend

Resend → **Emails → Receiving**. Resend gives the account a receiving address
ending in `.resend.app`. Copy it; step 4 uses it.

(Alternatively, set up receiving on a subdomain such as
`concierge.linkup.golf` with the MX record Resend shows. Don't use the bare
`linkup.golf`: its mail has to keep going to Google.)

## 3. Send `email.received` to the app

Resend → **Webhooks**. Open the existing webhook (the one pointing at
`…/api/webhooks/resend`) and tick **email.received** as well. Use the same
endpoint and the same signing secret.

**Only one deployment at a time should receive `email.received`.** If staging
and production both subscribe, the member gets two answers. Test with the
staging webhook subscribed. At release, untick it there and tick it on the
production webhook.

## 4. Copy info@ mail to Resend (Google Workspace)

Admin console → **Apps → Google Workspace → Gmail → Routing**. Add a rule:

1. **Email messages to affect:** Inbound.
2. **Envelope filter:** "Only affect specific envelope recipients" → Single
   recipient → `info@linkup.golf`.
3. **Also deliver to:** "Add more recipients" → Add → Advanced → put in the
   Resend receiving address from step 2.
4. Optional, recommended: in the same Advanced box, under **Headers**, choose
   "Add custom headers". Add the header `X-LinkUp-Concierge` with a random
   value you make up. Put the same value in `CONCIERGE_ROUTING_SECRET` in
   step 5. The concierge then answers only mail that really came through
   info@. If your Workspace doesn't offer custom headers, skip this and leave
   the setting empty.
5. Save. Gmail routing changes can take up to an hour to take effect.

## 5. Settings in Vercel

On the deployment you're testing (staging first):

| Setting | Value |
|---|---|
| `ANTHROPIC_API_KEY` | the key from Anthropic |
| `CONCIERGE_FROM` | `LinkUp Golf <info@linkup.golf>` (the default; set only to change it) |
| `CONCIERGE_STAFF_EMAILS` | `greg@linkup.golf` (you get a copy of every answer, plus a note when it hands something to you) |
| `CONCIERGE_ROUTING_SECRET` | the header value from step 4, if you set one |

Redeploy after adding them.

## 6. Test it

From the email address on your member account, write to info@linkup.golf:

- "Is there availability on December 17?"
- "What time is my tee time today?"
- "When is the next multi-foursome group?"
- "When is Sam Sailors playing next?"
- "Please add me to the December 20 round." (It should say the team will take
  care of it, and you should get a "needs you" note.)

Each email and its answer is recorded in the `concierge_messages` table, with
a status: `replied`, `needs_human`, `ignored` (and why), or `failed` (and why).

## What it won't do

- Answer anyone who isn't a member. Their email stays in the info@ inbox for
  you.
- Change anything. Joining, cancelling and guests are handed to you.
- Answer auto-replies or mailing lists, or anyone more than 15 times a day.
