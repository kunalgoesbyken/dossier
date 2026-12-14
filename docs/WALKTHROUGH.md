# Walkthrough recording script

About 3 minutes. Screen plus face cam, your own voice. Talk the bullets in your own words, do not read them. Open the live site once before recording so GitHub's "development port" notice is out of the way. The sample file loads by itself, so the first screen already shows a result.

## 0:00 Problem (face, 20 s)

- Every customer due diligence file needs the customer's roles and directorships, with dates. Most customers are not on Wikipedia. The facts are in what they hand you: a CV, an employer letter, a registry extract.
- Today an analyst reads those by hand and retypes the dates. When two documents disagree, nobody notices until the audit.

## 0:20 The customer file (screen, 60 s)

- Open the live site. The synthetic sample customer is already loaded. Say: four documents, read in a couple of seconds, 10 dated entries.
- Point at "Documents disagree": the CV says 2015, the registry says 2017. Both quotes sit side by side, each with "Quote found in source". Say: it flags a possible date conflict for the analyst and does not decide.
- Scroll the timeline. Every row has its sentence. Point at the role marked "may be public office" and at the row with no end date, listed as "end not stated" and never as held.
- Press "Add a document", paste two lines of your own text, press Add, and watch it appear in the timeline.

## 1:20 Ask a date, get the note (screen, 40 s)

- Change the "As of" date. Say: what did the customer hold that day, what ended in the 12 months before, and which roles may be public office.
- Press "Copy file note" and paste it into a text editor: documents read, every entry with its quote, the conflicts, the answer for the date, and the limits written in.
- Read the limits line once: extracted from the documents provided and not independently verified, no sanctions or PEP lists searched, "nothing found" is not "none exists".

## 2:00 Sources and how it works (screen, 30 s)

- Open the Sources panel: Wikipedia is built in and free; Companies House needs a key; paid vendors plug in through one small interface (`docs/PLUGINS.md`). Nothing paid is on by default.
- One LLM pass per document writes typed facts. SelfGraph stores each role in HydraDB with start, end and the quote. Point at "Agents": the same file is an MCP tool at `/mcp`.

## 2:30 Proof (screen, 25 s)

- Scroll to the numbers, or open `results/REPORT.md`. On the TimeQA official test split, 3,078 questions: Dossier misses a dated record 18.9% of the time, hybrid search 37.4%, vector search 46.0%, same model and same text.
- Say the link: TimeQA tests the step Customer file runs on your documents, reading a dated role out of text. Say the honest parts: graph facts alone tie, cost per question is higher once the graph build is counted, MultiHop-RAG has no official split and hybrid search wins there.
- Anyone can rerun every number with `make eval`, or offline from the cache with `make verify`.

## 2:55 Close (face, 10 s)

- Who it is for: compliance teams, for every customer, not only famous ones. What they get: a dated timeline with a receipt for every date, and a note for the file.
