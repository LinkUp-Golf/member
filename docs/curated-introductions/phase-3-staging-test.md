# Curated Introductions Phase 3: staging test (piece 5)

Staging is https://app-dev.linkup.golf. It holds copies of real members, so
anything that sends a message there reaches a real person.

**Never press "Send introductions" on staging, except between your own two
accounts** (your admin account and the test account, greg.lipper@gmail.com).
Everything else below sends nothing to anyone: saving answers, the reading,
Compare, Ask AI and Merge are silent.

## 1. As a member (the test account)

Sign in on staging as greg.lipper@gmail.com.

1. More → **Curated Introductions** → **Edit my answers**.
2. Write real answers, the way a member would. Include, so they get tested:
   - something you won't put up with ("No cigars, please", "no slow play")
   - a request about who you'd play with, if you'd like to test it
     ("people around my age")
3. **Submit**. After about half a minute, **Here's what we understood** appears.

Check:
- Is the summary right? Anything wrong or missing?
- Is your no-go under **Deal-breakers**?
- Leave a required answer blank and press Submit: you should be asked to fill it in.
- Re-open the page: it should not read your answers again unless you changed them.

## 2. As the admin (your own account)

Admin → **Curated Introductions** → search for the test account.

1. **Players who fit**: do the top few make sense? Anyone missing who should
   be there, or there who shouldn't be?
2. **Check:** lines (yellow): a "no" the other person hasn't answered yet,
   for you to confirm before sending. Do they read clearly?
3. **Compare their words** on two or three candidates: both people's answers
   side by side.
4. **Ask AI** on two or three of them (about 3 cents each). Is the verdict
   (introduce / maybe / skip) and the reason something you'd agree with?
5. **Industries & roles** (button at the top): did your answers add a new one?
   Try **Merge** and **Undo** on two that mean the same thing, if you see any.

Write down anything that reads wrong. Wording is cheap to change now.

## 3. Volunteers (Greg chose A, 3 Dec 2026)

The plan was 2–3 volunteers from the form test, on staging, with their OK.
One catch: **answers written on staging don't carry over to the live app**, so
a volunteer would write them twice. Two ways:

- **A (recommended):** you test alone on staging (sections 1–2), we release,
  and the volunteers are the first to fill it in on the live app. Nothing is
  automatic and you send every introduction, so a problem can be fixed before
  anyone else is introduced.
- **B:** volunteers test on staging first. They need to be active members on
  staging with the membership tag, and will get a sign-in code email from
  staging. A note you could send:

  > Thanks again for helping with the Curated Introductions test. The new
  > version is ready to try before it goes live: go to app-dev.linkup.golf,
  > sign in with your email, open More → Curated Introductions, and write a
  > few sentences for each question. You'll see a short summary of what we
  > understood; tell me if anything is wrong. This is a test copy of the app,
  > so you'd fill it in again once it's live. It takes about 10 minutes.

## 4. Release (after the test)

1. Run both SQL files on the **production** database, in order, in the
   Supabase SQL editor: `20261203000001_match_readings.sql`, then
   `20261203000002_match_pair_views.sql`.
2. Merge develop into main (pieces 2–4 go together).
3. Check https://app.linkup.golf/api/version shows the new build.
4. Members who already answered the old survey keep their place on the list
   (read from their ticked answers) until they write new answers.
