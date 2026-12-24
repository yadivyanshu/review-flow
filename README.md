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

1. Open Claude Code in the repository, on the branch you want to review. Install the repository's packages first: the plugin uses its TypeScript to see which function uses which.
2. Type `/review-flow` and choose the skill from the list. Its full name is `/review-flow:review-flow`. You can say what matters to you:
   - `/review-flow:review-flow only src/controllers and src/services are mine`
   - `/review-flow:review-flow compare with origin/master`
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

- A small Node server on your computer that only your computer can reach. It has no dependencies and sends nothing to other servers.
- Your approvals and notes are kept in `~/.review-flow`, one folder per branch.
- Claude reads the changed code, as in any Claude Code session.

## Update

```bash
claude plugin marketplace update review-flow
claude plugin update review-flow@review-flow
```

## License

MIT
