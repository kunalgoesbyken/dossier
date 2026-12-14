# Walkthrough recording script

About 3 minutes. Screen plus face cam, your own voice. Talk the bullets in your own words, do not read them. Open the live site once before recording so GitHub's "development port" notice is out of the way, and ask one question so the server is warm.

## 0:00 Problem (face, 20 s)

- Banks must screen every new customer and their directors: are they a politically exposed person, is there bad news about them.
- The hard part is time. A minister until 2019, onboarded in 2020: was he a PEP that day? Search hands the analyst a paragraph and leaves the dates to them. And the auditor later asks: what did you know then?

## 0:20 Onboard (screen, 45 s)

- On the live site, click the first example under "Real test questions where hybrid search failed". Say: this is a real question from the official test split, and the strong hybrid search said "unanswerable".
- Point at the answer, then the source sentence with "Quote found in source", then the path in the graph: person, the role with its dates, the role.
- Drag the as-of line on the timeline to a year before the role started. Show the answer change.

## 1:05 Monitor, review, audit (screen, 40 s)

- Scroll to "Where it fits in a KYC review" and name the four steps in one breath.
- Under "A new document arrives", press "Use a sample page", then "Add to the graph". Show the steps, the facts with their quotes, and "Already in the graph: John Bruton".
- Press "What changed". Say: at the periodic review the analyst sees only what is new.
- Back on the answer, press "Copy case note" and paste it into a text editor: subject, date checked, answer, quote, source, cost, time of the check.

## 1:45 How it works (screen, 30 s)

- One LLM pass per page writes typed facts. SelfGraph stores each role in HydraDB as a `Tenure` node with start and end dates and the quote.
- At question time the graph finds the person, keeps the roles whose dates overlap, and adds the best lines of their own page. The answer model sees only that.
- Point at "Agents" on the page: the same checks are an MCP server at `/mcp`.

## 2:15 Proof (screen, 35 s)

- Open `results/REPORT.md`. Read the headline: 47.3% for Dossier against 39.1% for the strong hybrid and 35.8% for plain vector RAG, on 3,078 official test questions, same model and same text.
- Show the ablation row: the same passages without the graph facts score like the hybrid, so the gain comes from the graph.
- Say the honest parts: graph facts alone tie with Dossier, cost per question is higher once the graph build is counted, and MultiHop-RAG has no official split.
- Show the `eval` GitHub Actions run and `make verify`: anyone can rerun every number from the cache for free.

## 2:50 Close (face, 10 s)

- Who pays: compliance teams at small fintechs and exchanges. What they get: an answer with its receipt, as of the day they checked.
