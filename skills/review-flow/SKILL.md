---
name: review-flow
description: Use when a person wants to review code changes themselves (their own, Claude's or a whole branch) and a plain diff is too long or hard to follow, asks for a review page or a flow-by-flow, guided review, types /review-flow, or says "apply my review". Not for finding bugs automatically.
---

# Review flow

A local page shows a branch's changes one flow at a time: what starts it, each function in the order it runs, what changed in it. The person comments, edits and approves there and presses "Send to Claude"; you apply the notes to the code and answer on the page.

**The review is the person's.** You prepare it and carry out what they write. The page is ready made in `app/` next to this file: never build another one, and never approve anything for them.

If the change is one or two small files, say that the normal diff is quicker and ask before going on.

## 1. Prepare

In the repository, on the branch to review (never switch the person's branch yourself):

```bash
node <this skill's folder>/app/review.js prepare
```

It prints the review folder, every changed piece with its id, the entry points that reach the changes, and the exact commands for the steps below. Options: `--base <branch or commit>`, `--only <path>` (repeatable). Work that is already merged needs `--base <the commit before it>`.

If many files have no commit by the person, ask whether to keep only theirs. If the review exists already, its approvals and notes are kept: go on from there.

## 2. Write flows.json in the review folder

Read the changed code first. Then:

```json
{
  "title": "Transfer call",
  "flows": [{
    "id": "transfer-call", "title": "The agent hands the call to a person", "group": "Calls",
    "about": "The caller asks for a person and the agent transfers the call.",
    "start": ["src/services/tools/transfer-call.ts#transferCall"],
    "also": ["config/calls.yml"]
  }],
  "explain": {
    "src/services/tools/transfer-call.ts#numberOf": { "what": "Picks the number to call: the team's own, else the account's.", "look": "Nothing is transferred when both are empty. Is that right?" }
  }
}
```

- **A flow is one thing somebody or something does**: a route, a tool, a job, a message from a queue. Name it in the words of the person's product.
- **Order**: the page shows a piece in the first flow that uses it and folds it in later ones. Put the smallest and most basic flow first and the ones that contain others last. Aim for at most 12 functions to review per flow (`check` prints the number); for a bigger one, first make flows of its parts, each starting at an inner function.
- **start**: ids from `prepare`. An unchanged entry point is a good start. **also**: ids that nothing leads to but that belong here, such as a removed function, a template or a setting. Import lines, tests and settings need no flow: they have pages of their own.
- **what**: for every changed function, one or two plain sentences on what it is for. In a changed function, say what is different now.
- **look**: only where the person has something to decide, or where you have a real doubt. Leave it out otherwise. A flow shows these words for functions only: a doubt about a constant or a type goes with the function that uses it.

Run `check` until it reports no problem, every changed function has its `what`, and what is left in no flow really belongs in none.

## 3. Real examples (optional)

Worth it when the flow can run here with made-up data. Put `record.js` in the review folder:

```js
const review = require('<this skill's folder>/app/record.js').recorder(__dirname, { hide: [/* secret values */] });
review.fake('src/models/index.ts', { findOrder: review.outside('Reads the order from the database', async id => ({ id, total: 30 })) });
const { cancelOrder } = review.load('src/services/orders.ts');
(async () => {
  await review.example({ flow: 'cancel-order', title: 'Already shipped', situation: 'The shopper cancels too late', input: { id: 'o1' } }, input => cancelOrder(input));
  review.save();
})();
```

Before `load`, fake the modules the file imports that reach a database, a queue or another service, under the path of the file they really resolve to (often an `index.ts`). That also keeps the rest of the application, and the settings it asks for, from loading. When such a file also exports a function you want to see run, pass it on from its own file: `priceOf: (...all) => review.load('src/services/prices.ts').priceOf(...all)`. Run the script and act on what it prints: a `refused` you did not plan and a fake that nothing loaded both mean the example is wrong. The network is blocked; allow it with `network: true` only for a test environment the person named. The page calls these recorded examples: say in `situation` that the data is made up when it is.

## 4. Open it and wait

- With the `preview_start` tool: add the entry that `prepare` printed to `.claude/launch.json` in the session's folder and start it by name. Without it: run the `serve` command in the background.
- Check that the page loads and shows the flows (without a browser: `<link>/api/code` lists them under `pages`).
- Run the `wait` command in the background. It ends when the person presses Send, which brings you back.
- Tell the person in a few lines: the link, the flows in order, which one to start with, and anything not shown.

## 5. When notes arrive

"Apply my review" in the chat means the same: run `wait`, it prints what was sent.

| Note | What to do |
|---|---|
| Edit | Apply it exactly as written, nothing more. It stays approved if the person had approved it. |
| Question | Answer it in the reply. Do not change code. Status `answered`. |
| Request | Change the piece it is on. If it is unclear or you think it is wrong, change nothing, say why, status `answered`. |

- When a note breaks something, such as a test that expected the old behaviour, fix only that and say so in the reply.
- **Stay with the noted piece.** The same thing in other places is a sentence in your reply ("the same is in x and y, tell me if you want it there too"), never a change.
- The project's own rules still hold: places its CLAUDE.md protects need the person's yes in the chat. Do not commit, stage or push.
- Run the project's type check, the tests around the change, and lint on the changed files. Many `lint` scripts rewrite the whole repository (`--fix`): run the linter itself without that.
- To see whether a failure is older than this work, try it on a copy in a temporary folder: `git archive <commit> | tar -x -C <folder>`, with a link to the repository's `node_modules`. Take the base for the branch as a whole, `HEAD` for your last changes. Never switch branches or stash for it.
- Correct the `what` in flows.json where a note made it untrue, and run `record.js` again when an example goes through the changed code.
- Write `answers.json` in the review folder, with a reply for every note and the real results of the checks, failures included. Then run `answer`, and `wait` in the background again.

```json
{
  "batch": "b1",
  "summary": "Your edit is in and one request is done. Type check passes, 13 of 13 tests pass. Nothing is committed.",
  "replies": [
    { "note": "nmjk3x0a1", "status": "done", "text": "It now always sends the fixed sentence. POST /auto-reply-list does the same as before: tell me if you want it there too." },
    { "note": "nmjk3x9f4", "status": "answered", "text": "So that closing a chat does not wait for the memory service. No code changed." }
  ]
}
```

## 6. End

When everything is approved, say so with what was changed on the way. Stop the page and the wait, and take the entry out of `.claude/launch.json`. Keep the review folder: it holds the person's approvals and notes.

## If something is off

| What you see | Do |
|---|---|
| "The repository is on … now" | The person switched branches. The page goes on by itself when they switch back. |
| "Another chat is already waiting" | Leave it to that chat, or ask the person to end it there. |
| "Port … is used by another program" | Run `prepare` again with the same options, then `serve`. Update the entry in `.claude/launch.json` if you use one. |
| No TypeScript that fits was found | Files are shown whole. Tell the person, and if they agree run the `npm install` that `prepare` printed, then `prepare` again. It puts TypeScript 5.9.3 in `~/.review-flow`, for this plugin only; the repository stays as it is. Version 7 can't be used for this, so a repository that has it needs this too. |
| A language other than TypeScript or JavaScript | Each file is one piece. Put the files into flows with `also`. |
