# Curated Introductions, Phase 3: written answers and AI reading

Status: **plan, not built** (3 Dec 2026). Design approved in
`docs/proposals/curated-introductions-open-ended.html`. Phase 1 (two-sided
matches) is live. Phase 2 (the test on four volunteers' answers) worked: the AI
read each person accurately, and it found the real rule clashes between pairs.

The admin screen is now called **Admin → Curated Introductions** (it was
"Matchmaking"). It's the same screen at the same address.

## What Phase 3 changes

### 1. Members write instead of ticking boxes

The survey under More → Curated Introductions becomes five written answers, in
the same two steps as today:

| Step | Prompt (the Google Form's wording, which worked) |
|---|---|
| Describe Yourself | You, as a person · You, in business · You, as a golfer |
| Describe Your Ideal Match | Who would you most like to be introduced to? · What makes a round great for you, and what spoils it? |

Step 2 had three prompts until Greg's staging test (3 Dec 2026): "the kind of
person you'd enjoy spending four hours with" and "the golfers you'd like to
play with" asked the same thing, so the same words went in every box. Now two
questions, one job each.

Gender and date of birth stay as private fields, as now.

Members who already answered keep those answers. Their ticked choices are still
used as facts until they write their own answers. Moving everyone across
properly is Phase 5.

### 2. The AI reads the answers when they're saved

One Claude call per member, only when their answers change. That costs about 2
cents a member. It turns the six answers into a private profile with these
parts:

- what they do and who they want to meet (industries, roles, seniority)
- golf: handicap, pace, attitude, rules, drinks, smokes, music
- deal-breakers, and soft preferences that only lower the ranking
- anything it was unsure about

The AI only fills in fixed lists, so nothing a member writes can make it do
anything else. Names, emails and phone numbers are never sent.

The member then sees a short **"Here's what we understood"** summary and can
correct it. The proposal agreed this.

### 3. The app finds the candidates (no AI at this step)

Rules use the profiles to remove clashes both ways, as today: Curated
Introductions turned off, already played together, Not now in the last 90 days,
and now the stated deal-breakers too. The rules then rank the rest on business,
golf and personal fit. Listing everyone stays free and instant.

### 4. The admin decides, with the AI's notes beside them

On Admin → Curated Introductions, open a member as today. Each candidate now
shows:

- **both members' own words, side by side** (business, golf, person, and what
  each is looking for)
- on **Ask AI**, the **AI's view of the pair**: introduce / maybe / skip, who benefits in
  business and why, how the round would go, and any clash with both sides'
  words quoted (for example, "drop another ball, do it!" against "keep the
  extra balls to one or two")

You still pick, and you still send. Members never see the AI's notes. The
notification and the queue are unchanged from Phase 1.

### Not in Phase 3

- Asking a member a quick question when a deal-breaker can't be checked (the
  cigar example). That's Phase 4.
- Moving existing members' answers across. That's Phase 5.

## Decisions (Greg, 3 Dec 2026)

1. **Where the "Describe Yourself" answers start from.** Greg asked for the
   member's LinkedIn profile first, then their app profile summary, then blank.
   **LinkedIn can't be used.** LinkedIn doesn't let an app read someone's
   profile from its URL. Even "Sign in with LinkedIn" gives only the name,
   email and photo, and copying the page automatically is against LinkedIn's
   terms and is blocked. So the answers start from the app profile's
   Professional, Personal and Golfer Summaries, or blank if there are none. The
   answer box can suggest "you can paste your LinkedIn About section here".
2. **Gender and age.** If a member says they don't want to play with a gender
   or an age group, matching respects it, both ways. The AI recognises the
   request in their words (for example "people around my age"), and the rules
   check it against the other member's private gender and date of birth. A
   member who gave neither, or chose "Prefer not to say", isn't matched with
   someone who has that request. Nationality, religion and ethnicity are still
   never used. If someone mentions them, the admin is told. A lawyer should
   glance at this before launch (from the proposal).
3. **The AI judges a pair only when the admin asks.** There's an **Ask AI**
   button on each candidate, at about 5 cents a pair. The answer is kept until
   either member changes their answers. Nothing is judged automatically.
4. **Industries and roles grow by themselves.** Digital assets / crypto, private
   investors / high-net-worth individuals, and cost-reduction / operations
   consulting are added now. After that, the lists live in the database rather
   than in the code. When a member's words name an industry or role that isn't
   on the list, the AI adds it, but it must reuse an existing one when it means
   the same thing ("CPA" = "Accounting"). New entries are added at once, and the
   admin screen lists them with a **Merge** button so a near-duplicate can be
   folded into an existing one. These lists are only for Curated
   Introductions; the Industry choice on the member profile is unchanged.
5. **Privacy policy.** Wording drafted in
   `docs/curated-introductions/privacy-policy-draft.md`, for Greg to add to
   linkup.golf.

## Progress

- **Piece 1, built 3 Dec 2026 (not released).** Tables and the AI reading,
  with tests. One live check on a volunteer's anonymised answers read them
  correctly, used the new "Cost-Reduction / Operations Consulting" industry,
  and cost about 4 cents. Nothing a member or admin can see yet. The migration
  `20261203000001` must be applied before piece 2 ships.
- **Piece 2, built 3 Dec 2026 (not released).** More → Curated Introductions
  now asks the six written answers, started from the profile summaries, then
  shows "Here's what we understood" with **Edit my answers**. Required: your
  business, your golf, who you'd like to meet in business, and the golfers
  you'd like to play with; "You, as a person" is optional (step 2 later cut
  to two questions, see above). If gender or
  date of birth is missing, the member is pointed to their profile. **Pieces 2
  and 3 must go to production together**: until piece 3, someone who only
  wrote answers can't appear on the admin's list.
- **Piece 3, built 3 Dec 2026 (not released).** The admin's candidate list now
  reads the AI's reading. Gender and age requests, and anything a member firmly
  rules out (smoking, slow play...), take people off the list both ways. When
  the other person simply hasn't said (most people never mention smoking),
  they stay on the list with a "Check:" line for the admin rather than
  vanishing. Members who still have only the old ticked answers are read in
  the same terms, so old and new can be matched together. Checked on staging:
  the test account got 46 candidates and 18 were ruled out.
- **Piece 4, built 3 Dec 2026 (not released).** On each candidate, **Compare
  their words** shows both members' answers side by side (or their profile
  summaries, marked, if they haven't written any), and **Ask AI** gives the
  AI's view: introduce / maybe / skip, why, and any clash, quoted. The answer
  is kept until either member changes their words. **Industries & roles**
  (a button at the top of the screen) lists the categories with how many
  members use each, new ones first, with Merge and Undo. Needs the migration
  `20261203000002`.
- **Piece 5, ready 3 Dec 2026.** All four pieces are on staging. The test steps,
  the volunteer choice and the release steps are in
  [phase-3-staging-test.md](phase-3-staging-test.md). Greg tests alone on
  staging; the volunteers are the first to fill it in on the live app.

## How I'd build it (small pieces, staging first)

1. **The reading and the category lists.** Stores the answers and the AI's
   profile in a new private table, with RLS on and no policies, like
   `member_match_profiles`. Moves the industry and role lists into the
   database, so new ones can be added (decision 4). Re-reads only when the
   answers change. Tests for the rules.
2. **The survey screens.** The six written answers, pre-filled as in decision 1,
   and the "Here's what we understood" summary.
3. **Matching rules** that read the AI profile: deal-breakers filter, fit ranks.
4. **The admin screen.** Both members' words side by side, the **Ask AI**
   button (its answer kept), and the list of new categories with **Merge**.
5. **Staging test.** You and your test account fill it in. Then 2–3 volunteers
   from the form test, with their OK. Then release.

Each piece is its own release to staging, so you can check it as it goes.

`ANTHROPIC_API_KEY` is already set for the email concierge, so no new paid
service is needed.
