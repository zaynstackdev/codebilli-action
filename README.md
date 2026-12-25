<div align="center">

# Codebilli

**AI code review for GitHub that checks every problem twice before it bothers you.**<br>
Your key, your runner, your code. Nothing passes through us.

[![Tests](https://github.com/zaynstackdev/codebilli-action/actions/workflows/ci.yml/badge.svg)](https://github.com/zaynstackdev/codebilli-action/actions/workflows/ci.yml)
[![AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-ffc24a)](LICENSE)
[![Your own key](https://img.shields.io/badge/key-your%20own-5c2a4f)](#your-key-and-your-code)

<a href="https://github.com/zaynstackdev/codebilli-action/pull/1"><img src="media/finding.png" width="720" alt="A Codebilli comment on a pull request: a session that should last a day now expires after 86 seconds, with the code path and the line that proves it"></a>

<sub>From our <a href="https://github.com/zaynstackdev/codebilli-action/pull/1">demo pull request</a>: two planted bugs, both found, with a free model, in 13 seconds.</sub>

</div>

Most review bots tell you everything they think. Codebilli tells you what it could **prove**. One pass looks for problems. A second
pass, with fresh eyes, tries to knock each one down: it must name the input that breaks and quote the line that shows it. We check
that the line really exists. What doesn't survive is never posted.

*Billi is Hindi for cat. A good one brings you the mouse, not every leaf that moved.*

## Add it in two minutes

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

## What you get

- **At most five comments,** on the exact lines, each with the input that breaks and the line that proves it.
- **One summary** that is edited with every push, never repeated.
- **It says when it didn't see everything:** limit reached, diff too large, provider down.
- **It can't approve, merge or push,** and it never fails your build because of a finding. A person decides.

## Pick a model

Write `provider/model`. Anthropic, OpenAI, Google, DeepSeek, OpenRouter and about 40 others work.

| Example | Typical review | Largest |
|---|---|---|
| `anthropic/claude-haiku-5-5`, `openai/gpt-6-luna` | $0.01 | $0.03 |
| `openai/gpt-6.1-terra` | $0.07 | $0.32 |
| `anthropic/claude-sonnet-5-6` | $0.14 | $0.63 |
| `anthropic/claude-opus-5-6` | $0.28 | $1.27 |
| `openrouter/<any model there>` | its price is read from their list | |

These are estimates from 52 real commits with prices of December 2026, not promises. A review stops before it costs more than `max-usd`.

## Settings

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

Honestly: **careful, but it misses a lot.** On five real pull requests with 12 known bugs, using a free model, it found 3. All 6 of its
comments were right. On the same five, the comments a well-known paid reviewer published in July 2025 caught 8 of 12, and about half of
them were right. Five pull requests are far too few to rank anyone, and a stronger model may do better.

So use it as a second pair of eyes that rarely cries wolf, not as your only reviewer. Finding more is what we are working on.

## Your key and your code

- Everything runs on your GitHub runner. There is no server of ours and no tracking.
- Your code goes to one place: the model provider you chose. Passwords and keys we recognise in it are replaced first.
- Your code is read, never run.
- Pull requests from forks and drafts are skipped, so strangers can't spend your key.
- Free models are refused on private repositories, because what they are sent may be kept.
- Text in a pull request is treated as data. It can still fool a model, so keep reviewing yourself.

## Try it on your own computer

Nothing is posted anywhere. You need Node.js 24 and [uv](https://docs.astral.sh/uv/).

```bash
git clone https://github.com/zaynstackdev/codebilli-action.git && cd codebilli-action
npm run engine
cp .env.example .env.local     # put one key in it
npm run review -- --repo ../my-project --base main
npm run review -- --pr owner/repo#12
```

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
