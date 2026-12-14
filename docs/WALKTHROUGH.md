# Walkthrough recording script

About 3.5 minutes. Screen plus face, your own voice. Say the points in your own words; do not read them out.

Before you press record:
- Open the live site once and wait until the sample case shows a timeline. The first load can take a few seconds.
- Have a text editor open to paste the file note into.
- Have `results/REPORT.md` open in a second tab.
- Keep the demo to the synthetic sample. Do not paste real customer text.

## 0:00 The problem (face, 20 s)

- Every customer file needs the customer's jobs and directorships, with dates. Most customers are not on Wikipedia. The facts are in what they hand you: a CV, an employer letter, a company registry extract.
- Today an analyst reads these by hand and retypes the dates. When two documents disagree, nobody notices until an audit.

## 0:20 The case file (screen, 60 s)

- Open the site and press "Build the sample timeline". The sample customer, Anselm Varga, loads. Say: four documents, read and turned into a dated timeline.
- Point at the timeline. Say: each role is a bar, and you can switch between by organisation and by document.
- Click a role. The drawer shows the exact sentence it was read from, with "Quote found in source".
- Point at the date conflicts. Say: his CV says director since 2015, the registry says 2017. Both sentences sit side by side. Dossier flags a possible conflict for the analyst and does not decide which is right.
- Point at the role with no end date. Say: it is listed as "end not stated", never as still held.

## 1:20 Pick a date, get the note (screen, 45 s)

- Change the "As of" date to 1 March 2024. Say: what did this person hold that day.
- Point at the grid operator CFO job marked "may be public office". Say: one model call suggests it, the analyst decides.
- Press "Copy file note" and paste it into the editor. Say: documents read, every entry with its quote, the conflicts, the answer for the date, and the limits written in.
- Read the limits line once: taken from the documents provided and not independently checked; no sanctions or watch lists searched; "nothing found" does not mean none exists.

## 2:05 Look back and ask (screen, 35 s)

- In "What the file knew, one document at a time", press 2, Registry extract. Say: this is the file as it stood right after the second document. An auditor asks what you knew when you decided; this shows it. It is a real bi-temporal read in SelfGraph, not a saved copy.
- Point at "What Registry extract changed". Say: each document lists what it added.
- Press 4 to go back to the full file.
- In "Ask this file", type "Who won the football World Cup?" and press Ask. Say: nothing in this file covers that, so it says so, and no model was called.
- Type "Was he a director at Halden in 2019?" and press Ask. Say: it answers only from this file's entries, and each number in brackets is a quote you can read.

## 2:40 Add your own document (screen, 20 s)

- Under "Add a document", choose Paste text, type two lines such as "Director of Example Ltd from June 2021 to May 2023.", pick CV, press Add.
- Say: it appears in the timeline with its sentence. Files (.txt, .pdf) and web pages work the same way. Documents stay in server memory and are deleted on restart.
- Mention the other tabs in one line: public figure lookup for people on Wikipedia, and asking a question in plain words.

## 3:00 The numbers (screen, 30 s)

- Scroll to Results. Say: TimeQA, the official hard test split, 3,078 questions, same model and same text for every method.
- Dossier answers 47.0% right, hybrid search 39.1%, plain vector search 35.8%. The ranges are 95% intervals.
- Analyst view: how often a method says "no role found" when the page has one. Dossier 7.6%, hybrid 37.4%, vector 46.0%. Lower is better.
- Point at "Where it does not win" and say the honest parts: when there is no record, Dossier says so 25.6% of the time against the hybrid's 60.2%, so the analyst checks more answers; the date-ranking step did not raise accuracy over our first version, it cut missed records; the graph build adds cost; and on the secondary news benchmark MultiHop-RAG a hybrid given more context wins.
- Say: every number is rerun by `make eval`, or offline from the cache with `make verify`.

## 3:25 Close (face, 10 s)

- Who it is for: compliance and onboarding teams, for every customer, not only famous ones. What they get: a dated timeline with the source sentence for every date, and a note for the file.
- It also runs as an MCP server, so an agent can call the same tools.

## If something fails while recording

- Page shows an error banner: wait 20 seconds and press Try again. The free model quota can run out; the sample case does not need it.
- Adding your own document says the service failed: skip that step and say the sample is the demo.
- Site will not load: use the backup link in the README.
