<div align="center">

# Codebilli: open source AI code review for GitHub

**It checks every problem twice before it bothers you.**<br>
Your key, your runner, your code. Nothing passes through us.

[![Tests](https://github.com/zaynstackdev/codebilli-action/actions/workflows/ci.yml/badge.svg)](https://github.com/zaynstackdev/codebilli-action/actions/workflows/ci.yml)
[![AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-ffc24a)](LICENSE)
[![Your own key](https://img.shields.io/badge/key-your%20own-5c2a4f)](#what-happens-to-your-key-and-your-code)

<a href="https://github.com/zaynstackdev/codebilli-action/pull/1"><img src="media/finding.png" width="720" alt="A Codebilli comment on a pull request: a session that should last a day now expires after 86 seconds, with the code path and the line that proves it"></a>

From our <a href="https://github.com/zaynstackdev/codebilli-action/pull/1">demo pull request</a>: two planted bugs, both found, with a free model, in 13 seconds.

</div>

**Codebilli is an open source GitHub Action that reviews pull requests with AI, using your own model key.** It runs on your GitHub runner
and comments on the exact lines. Each problem is checked a second time before it is posted. It takes keys from
Anthropic, OpenAI, Google, DeepSeek and about 40 others. A typical review with a small model costs about one cent (our estimate).

*Billi is Hindi for cat. A good one brings you the mouse, not every leaf that moved.*

[Add it](#how-to-add-ai-code-review-to-github) · [How it works](#how-does-codebilli-work) · [Compare](#codebilli-compared-with-coderabbit-pr-agent-and-others) ·
[How good is it?](#how-good-is-it) · [FAQ](#frequently-asked-questions)

## How to add AI code review to GitHub

**1.** Make a key at your model provider, best one only for this, with a monthly limit. Save it in your repository under **Settings →
Secrets and variables → Actions** as `CODEBILLI_KEY`.

**2.** Add `.github/workflows/codebilli.yml`:

```yaml
name: Codebilli
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: codebilli-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: zaynstackdev/codebilli-action@v1
        with:
          api-key: ${{ secrets.CODEBILLI_KEY }}
          model: anthropic/claude-haiku-5-5
```

**3.** Open a pull request. That's all.

## How does Codebilli work?

1. **You open a pull request.** GitHub starts the Action on your own runner. Your code is read, never run.
2. **It hides what it recognises as passwords and keys,** then sends the change to the model provider you chose.
3. **The first pass looks for problems,** with [PR-Agent](https://github.com/the-pr-agent/pr-agent) or
   [Open Code Review](https://github.com/alibaba/open-code-review).
4. **The second pass tries to knock each one down.** To survive, a problem needs an input that breaks and a quoted line that shows it.
5. **Plain code checks that the quoted line really exists.** What doesn't survive is never posted.

The second check isn't perfect: it lets some wrong comments through and drops some real bugs. [Our numbers](#how-good-is-it) show how often.

## What do you get?

- **At most five comments,** on the exact lines, each with the input that breaks and the line that proves it.
- **One summary** that is edited with every push, never repeated.
- **It says when it didn't see everything:** limit reached, diff too large, provider down.
- **It can't approve, merge or push,** and it never fails your build because of a finding. A person decides.

## Which AI models can you use?

Write `provider/model`. Codebilli knows Anthropic, OpenAI, Google, DeepSeek, OpenRouter and about 40 others. The
[numbers we publish](#how-good-is-it) come from DeepSeek V4.1 Flash, so please [tell us](https://github.com/zaynstackdev/codebilli-action/issues) if another
model gives you trouble. **OpenRouter has a known problem in version 1.0.0:** the default `fast` review fails there.

| Example | Typical review | Largest |
|---|---|---|
| `anthropic/claude-haiku-5-5`, `openai/gpt-6-luna` | $0.01 | $0.03 |
| `openai/gpt-6.1-terra` | $0.07 | $0.32 |
| `anthropic/claude-sonnet-5-6` | $0.14 | $0.63 |
| `anthropic/claude-opus-5-6` | $0.28 | $1.27 |
| `openrouter/<any model there>` | its price is read from their list | |

These are estimates from 52 real commits with prices of December 2026, not promises. A review stops before it costs more than `max-usd`.

## Which settings are there?

| Input | Default | What it does |
|---|---|---|
| `api-key` | | Your key. Required |
| `model` | `anthropic/claude-haiku-5-5` | Looks for problems |
| `check-model` | same as `model` | Does the second check. Same provider |
| `review` | `fast` | `fast`: [PR-Agent](https://github.com/the-pr-agent/pr-agent) looks at the change. `deep`: [Open Code Review](https://github.com/alibaba/open-code-review) opens other files too, slower and dearer. `basic`: one call, nothing to install |
| `max-usd` | `0.25` | The most one review may cost. `deep` needs more with a strong model |
| `price` | | Dollars per million tokens, in/out, only for a model we can't find a price for |

Outputs: `problems` and `cost-usd`.

A `.codebilli.json` on your main branch is optional:

```json
{
  "enabled": true,
  "ignore": ["**/fixtures/**"],
  "rules": ["Every query filters by tenant"],
  "minSeverity": "medium",
  "maxComments": 5
}
```

It also reads the rules in your `CLAUDE.md`. Both come from the main branch, so a pull request can't change the rules it is judged by.

## How good is it?

Honestly: **it misses a lot.** On 26 real pull requests with 75 known bugs, using a free model, it found 18. Of its 37 comments, 23
matched a known bug. That was version 1.0.0, and a stronger model may do better.

An earlier version of this page said that all 6 of its comments were right. That was a test on five pull requests, and too small to mean much.

So use it as a second pair of eyes, not as your only reviewer. Finding more is what we are working on.

## Codebilli compared with CodeRabbit, PR-Agent and others

| | Codebilli | [CodeRabbit](https://www.coderabbit.ai/pricing) | [PR-Agent](https://github.com/the-pr-agent/pr-agent) | [Kodus](https://github.com/kodustech/kodus-ai) | [Claude Code Action](https://github.com/anthropics/claude-code-action) |
|---|---|---|---|---|---|
| **What it is** | A GitHub Action | A hosted service | An Action, command line tool or webhook | A platform, hosted or on your server | A GitHub Action for many jobs, review included |
| **Open source** | Yes, AGPL-3.0 | No | Yes, MIT | Yes, AGPL-3.0 | Yes, MIT |
| **Runs on** | Your GitHub runner | Their servers. Your own on Enterprise | Your runner or server | Their servers or yours | Your GitHub runner |
| **AI model** | Your key, many providers | Included | Your key, many providers | Your key, many providers | Claude: Anthropic, Bedrock, Vertex, Foundry |
| **Price** | Free, plus your model's bill | From $1 a review. Free for public repositories | Free, plus your model's bill | Free with your key. Teams $10 per developer a month | Free, plus your model's bill |
| **Works with** | GitHub | GitHub, GitLab, Bitbucket, Azure DevOps | GitHub, GitLab, Bitbucket, Azure DevOps, Gitea | GitHub, GitLab, Bitbucket, Azure DevOps, Forgejo | GitHub |
| **Best for** | Few comments, each checked twice | No setup, many features | Many platforms and commands | Teams who want rules and a dashboard | Letting Claude also write code |

Read on each project's own pages on 25 December 2026. We have not measured the others on the same pull requests, so this table says nothing about who
finds more bugs. Something wrong? [Tell us](https://github.com/zaynstackdev/codebilli-action/issues).

**Looking for an open source CodeRabbit alternative?** Take PR-Agent or Kodus if you use GitLab or Bitbucket, Kodus if you want a
platform for a whole team, and Codebilli if you want one small file on GitHub and at most five comments. Codebilli uses PR-Agent as its normal first pass and adds the
second check, a spending limit and the filter. If your repository is public, CodeRabbit is free too, and it takes less work.

## What happens to your key and your code?

- Everything runs on your GitHub runner. There is no server of ours and no tracking.
- Your code goes to one place: the model provider you chose. Passwords and keys we recognise in it are replaced first.
- With an OpenRouter key, `deep` doesn't ask OpenRouter to avoid companies that keep or train on code. Don't use that pair for private code.
- Your code is read, never run.
- Pull requests from forks and drafts are skipped, so strangers can't spend your key.
- Free models are refused on private repositories, because what they are sent may be kept.
- Text in a pull request is treated as data. It can still fool a model, so keep reviewing yourself.

## How to review code on your own computer

Nothing is posted anywhere. You need Node.js 24 and [uv](https://docs.astral.sh/uv/).

```bash
git clone https://github.com/zaynstackdev/codebilli-action.git && cd codebilli-action
npm run engine
cp .env.example .env.local     # put one key in it
npm run review -- --repo ../my-project --base main
npm run review -- --pr owner/repo#12
```

## Frequently asked questions

### Is Codebilli free?

Yes. The Action is free and open source under AGPL-3.0. You pay only your model provider: about one cent for a typical review with Claude
Haiku 5.5, and about 28 cents with Claude Opus 5.6. These are estimates from December 2026. A review stops before it passes your limit. That is
25 cents unless you change it, so raise `max-usd` for a strong model.

### Is AI code review good enough to replace a person?

No. On 26 real pull requests with 75 known bugs, Codebilli 1.0.0 found 18 with a free model, about one in four. Of its 37 comments, 23 matched
a known bug. It's a second pair of eyes that never gets tired, and a person should still approve every change.

### Is my code sent anywhere?

Only to the model provider you choose, from your own GitHub runner. We have no server in between and no tracking. Check your provider's
terms to see what it keeps. On private repositories, Codebilli refuses free models, because what they are sent may be kept.

### Can I use my own API key?

Yes, that's the only way it works. Save the key as a secret in your GitHub repository, best one made only for this, with a monthly limit at the
provider. GitHub keeps secrets out of the logs, and pull requests from forks never get it.

### What is the difference between Codebilli and PR-Agent?

PR-Agent finds, Codebilli decides. PR-Agent is a bigger tool with many commands and platforms. Codebilli runs it unmodified as the first
pass, then checks each problem again, drops what it can't back up, and posts at most five comments.

### Does it work with GitLab or Bitbucket?

Not yet, only GitHub. PR-Agent and Kodus support both.

### Can it block a merge or change my code?

No. It can only write comments. It can't approve, push or merge, and a finding never fails your build.

### Is this the same as codebilli.com?

It's the same reviewer. [codebilli.com](https://codebilli.com) is our hosted version, and it isn't open to everyone yet. This Action needs no account with us.

### How mature is it?

It's new: version 1.0.0 came out on 25 December 2026. It has automated tests, and its reviews were measured on real pull requests on our own
computer. Expect rough edges on GitHub's runners, and please [report them](https://github.com/zaynstackdev/codebilli-action/issues).

## Thanks

Codebilli stands on two open source engines, used unmodified: [PR-Agent](https://github.com/the-pr-agent/pr-agent) (MIT) and
[Open Code Review](https://github.com/alibaba/open-code-review) by Alibaba (Apache-2.0). They look for problems, and Codebilli decides
which ones hold up. Please star them too.

---

<div align="center">

Made by [ZaynStack](https://zaynstack.com), a small independent app studio. **If the cat caught a real bug for you, a star helps others
find it.**

[AGPL-3.0](LICENSE): use it and change it freely. If you run a changed version as a service for others, share your changes.<br>
Not affiliated with GitHub or any model provider.

</div>
