# review-flow

A Claude Code plugin to review a branch flow by flow, instead of reading one long diff.

Claude reads what changed, groups it into flows (one route, one tool or one job each) and opens a page on your own computer. It shows each function in the order it runs, with the old and new lines. You approve, comment or edit there and press **Send to Claude**. Claude changes the code, answers your questions and shows what it changed. It never commits.

## Install

You need Claude Code, git and Node 20 or newer. In Claude Code:

```
/plugin marketplace add yadivyanshu/review-flow
/plugin install review-flow@review-flow
```

Then open a new chat.

Or in a terminal:

```bash
claude plugin marketplace add yadivyanshu/review-flow
claude plugin install review-flow@review-flow
```

## Use

1. Open Claude Code in the repository, on the branch you want to review.
2. Type `/review-flow` and choose the skill from the list. Its full name is `/review-flow:review-flow`. You can say what matters to you:
   - `/review-flow:review-flow only src/controllers and src/services are mine`
   - `/review-flow:review-flow compare with origin/master`
   - `/review-flow:review-flow only the last commit`
3. Open the link Claude gives you and start with the first flow.
4. For each function, choose **Looks good**, **Comment** or **Edit code**.
5. Press **Send to Claude** when you have some notes. You do not have to finish everything first.
6. Read the answers and changes on the page. Go on until everything is approved, then commit yourself.

## Good to know

- Keep the chat open while you review. If it was closed, open a chat in the same repository and write `apply my review`.
- A note changes only the function it is on. If the same thing is in other places, Claude tells you and leaves it alone.
- Changes that are not committed yet are included.
- It works best for TypeScript and JavaScript backends. In frontend code, a whole class or template is one block. Other languages are shown file by file.
- Tested on macOS. Not tried on Windows yet.

## What it runs and stores

Everything happens on your computer. The plugin has no account, no tracking and no dependencies, and its scripts send nothing to other servers. The only thing it may download is TypeScript, after you agree. Claude reads the changed code and your notes, as in any Claude Code session.

It runs:

- A small Node server for the review page, which only your computer can reach.
- `git`, to read what changed. It never commits, stages, pushes or switches your branch.
- The TypeScript compiler, to see which function uses which, also in JavaScript projects. It takes the first one that fits: from your repository's `node_modules`, a project folder next to your repository, `~/.review-flow`, the global packages (it asks `npm` where they are) or VS Code. TypeScript 7 can't be used for this. If none fits, Claude asks before it installs TypeScript 5.9.3 from npm into `~/.review-flow`. Set `REVIEW_TYPESCRIPT` to a `node_modules/typescript` folder to choose it yourself.
- Your project's own type check, tests and linter, after Claude has applied your notes. To see whether a failure is older than your branch, Claude may run them on a copy of an earlier commit in a temporary folder.
- Sometimes a recorded example: Claude writes a small script that runs some of your project's functions with made-up data, to show what goes in and out. Network connections are blocked in it, unless you name a test environment it may use.

It reads the email in your git settings and the author emails of the branch's commits, only to tell you which files have no commit of yours. They are not saved.

It writes:

- Your approvals and notes, with the code they are about, in `~/.review-flow`, one folder per branch. They stay there until you delete them.
- An entry in your project's `.claude/launch.json` while the page is open, when the page is shown in the desktop app. Claude takes it out at the end.
- The changes to your code that you ask for in your notes.

## If something is off

- **Whole files are shown instead of functions**: no TypeScript that fits was found. Ask Claude to install it for the plugin.
- **The page says Claude is not listening**: write `apply my review` in the chat.
- **The page says the repository is on another branch**: switch back, and it goes on by itself.
- **The port is used by another program**: ask Claude to prepare the review again. It picks another port and keeps your notes.

Anything else: [open an issue](https://github.com/yadivyanshu/review-flow/issues).

## Update

```bash
claude plugin marketplace update review-flow
claude plugin update review-flow@review-flow
```

## License

MIT
