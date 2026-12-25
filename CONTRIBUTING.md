# Helping the cat

Thank you! The most useful thing you can send is a **pull request where Codebilli was wrong or missed a bug**, if its code is public. Open
an issue with the link and what you expected.

For code:

```bash
npm install && npm run engine
npm run typecheck && npm test      # no key needed, nothing leaves your computer
```

| Place | What |
|---|---|
| `action.yml`, `action/main.ts` | The GitHub Action |
| `src/core/` | Finding, the second check, limits, comments |
| `src/providers/` | How each model company is called |
| `engine/` | Runs PR-Agent and Open Code Review, unmodified |
| `cli/` | The same review on your own computer |

Rules: never log or print code, prompts, findings or keys. Never claim an accuracy that wasn't measured. The engines stay unmodified.

This repository is exported from the one we develop in, so your change is applied there and comes back here, with your name in the commit.
By sending a pull request you agree that ZaynStack may also use your change in the hosted Codebilli.

Found a security problem? Please write to hello@zaynstack.com instead of opening an issue.
