# Hand-me-down

**Lend a power, not a password.**

You are back from a trip, and the receipts are in your account. Rosa needs one number from them. You do not want to give Rosa your password, and you do not want to do the sums.

So you lend Rosa a helper that works on your real account. It can do only what you ticked, and you can take it back. If somebody breaks the helper completely, they still do not get your login, because it was never on that computer.

**Try it:** https://hmd-copy-cah43.sprites.app. The page is yours for 60 seconds. Tell it what to change, then press "Try to steal Sam's login".
At [/folder](https://hmd-copy-cah43.sprites.app/folder) press the microphone and ask what everybody owes. The helper reads one lent folder of made-up receipts and answers out loud. Then ask it to open the bank letter beside them.

Built for the Fly.io Hack-mas, December 2026.

## How it works

Sam lends. Rosa receives.

1. Sam ticks what Rosa may do and presses one button. Rosa gets a link to a helper with its own computer, a Fly Sprite, made from a checkpoint in about 17 seconds.
2. The helper holds no login. For everything real it asks Sam's counter, a small server on Sam's own Sprite.
3. The counter checks who is asking and what was lent. Only then does it use the account, through a Fly connector.
4. Sam takes it back. The door between the two computers is deleted, and the helper is cut off in about 2 seconds.

The model may be talked into anything, and it really tries. What stops it is the other computer, not its instructions.

## Lending one Box folder

Connect Box to an agent and it can open everything you can. Here Rosa's helper can open one folder, until a date, and Sam's own Box keeps the list. This is the real file from the demo account, `Who has my folders.md`:

> **Lisbon trip receipts**
> - Lent to **Everyone**, to read only, until it is taken back
> - Last opened 30 Dec 2026, 16:08 UTC: Boat.txt, Dinner.txt, Hotel.txt, Train.txt
> - Tried to open something else 5 times. Refused every time.

The counter writes that file, not the helper. It lies beside the lent folders, never in one, and it is the only thing ever written to Box.

## What each service does

| Service | What it does here |
|---|---|
| Fly checkpoint and fork | A working helper with its own computer, in seconds |
| Fly connectors | The logins stay with Fly. The helper's computer is refused by name |
| Fly Sprite identity | Fly writes the caller's name on every request, so one helper cannot pretend to be another |
| Fly service grants | The one door between the two computers |
| Fly network rules | Limit what the helper's computer can reach |
| WorkOS | Sends a six digit code by email, so only the person it was meant for can open a gift |
| Box | The folder that is lent. The counter allows that one folder, read only, and checks again on every read. Sam's Box also keeps the list of who has what |
| GitHub | Every change to the page is a commit in Sam's repository |
| Gemini | Works out what a visitor means, and reads the papers. Plain code does the adding |
| Deepgram | Hears a question and says the answer out loud, so nobody has to type or read. It understands many languages and speaks seven |

## Run it with no accounts

You need Node 22 or newer. There is nothing to install.

    cd app
    node practice.mjs

Open http://127.0.0.1:4180 to lend something and http://127.0.0.1:4181 for the 60 second page. The rules, pages and limits are the real ones. Only the machines are pretend, and the email code is always 246810.

Tests: `cd app && node --test`

## Where to look

- **Sam's Sprite:** `counter.mjs` (every limit), `door.mjs` (the email lock), `gifts.mjs` (who has what), `folder.mjs` (one Box folder), `box-list.mjs` (the list in Box), `store.mjs` (GitHub)
- **The helper's Sprite:** `guest.mjs`, `reader.mjs`, `think.mjs`, `ears.mjs`
- **The public page:** `page.mjs`, `page.html`, `steal.mjs` (the real break-in attempts)
- **Sam's computer:** `desk.mjs`, `maker.mjs`, `fly.mjs`

## Honest limits

- Whoever has a plain link can use it. Add an email to lock a gift to one person.
- A locked gift still passes the code through the helper's own copy. A stolen link alone does not open it.
- The email code works on Fly with a real inbox. It is sent from a WorkOS test environment, so it can land in spam.
- On Gemini's free tier, Google may use what visitors type. The papers here are made up for that reason.
- The recording of a question goes to Deepgram to be written down. This code never saves it.
- The helper opens 12 papers of a folder at most, and cannot read Word or Excel files. When it has not seen everything, it says so in the answer.
- One visitor gets 30 questions in ten minutes, and there is a daily limit for everybody. After that, plain rules answer instead of the model.

## Credits

The font is Bricolage Grotesque, under the SIL Open Font License (`app/OFL.txt`). The three buttons in `app/ui` were made with [Bluma](https://bluma.design). The code was written with AI coding agents.
