# Walkthrough recording script

About 3 minutes. Screen plus face cam, your own voice. Talk the bullets in your own words, do not read them.

## 0:00 Problem (face, 20 s)

- Banks must check every new customer and their directors: are they a politically exposed person, is there bad news about them.
- The hard part is time. A minister until 2019, onboarded in 2020: was he a PEP that day? Search tools hand the analyst a paragraph and leave the dates to them.

## 0:20 The app (screen, 60 s)

- Open the live site. Pick a role example. Read the question aloud.
- Point at the answer, then the path (person, role, organisation), the dates, and the quoted sentence.
- Drag the as-of slider to a date before the role started. Show the answer change.
- Switch to adverse media. Ask one example. Show the "as known on" date: articles published after it are not used.
- Open `/mcp` in the README: an agent can call the same checks.

## 1:20 How it works (screen, 40 s)

- Show `bench/timeqa/schema.json`: a `Tenure` node with start and end dates and the quote.
- One LLM pass per page writes typed facts. SelfGraph stores them in HydraDB.
- At question time the graph finds the person, keeps the roles whose dates overlap, and adds the best lines of their own page. The answer model sees only that.

## 2:00 Proof (screen, 50 s)

- Open `results/REPORT.md`. Read the headline: Dossier vs plain vector RAG vs the strong hybrid, on the official TimeQA test split, with accuracy, cost and latency per question.
- Say what is fair: same text, same model, same budget, tuned on dev only, test run once.
- Show the ablation row: the same passages without the graph score lower, so the gain comes from the graph.
- Say the honest parts: the strong hybrid is close (give the p-value), MultiHop-RAG has no official split.
- Show the `eval` GitHub Actions run and `make verify`: anyone can rerun every number from the cache for free.

## 2:50 Close (face, 10 s)

- Who pays: compliance teams at small fintechs and exchanges. What they get: an answer with its receipt, as of the day they checked.
