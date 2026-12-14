# Walkthrough recording script

About 3 minutes. Screen plus face, your own voice. Say the points in your own words; do not read them out.

Before you press record:
- Open the live site once and wait until the sample case shows a timeline. The first load can take a few seconds.
- Have a text editor open to paste the file note into.
- Have `results/REPORT.md` open in a second tab.
- Keep the demo to the synthetic sample. Do not paste real customer text.

## 0:00 The problem (face, 20 s)

- Every customer file needs the customer's jobs and directorships, with dates. Most customers are not on Wikipedia. The facts are in what they hand you: a CV, an employer letter, a company registry extract.
- Today an analyst reads these by hand and retypes the dates. When two documents disagree, nobody notices until an audit.

## 0:20 The case file (screen, 60 s)

- Open the site. The sample customer, Anselm Varga, is already loaded. Say: four documents, read and turned into a dated timeline.
- Point at the timeline. Say: each role is a bar, and you can switch between by organisation and by document.
- Click a role. The drawer shows the exact sentence it was read from, with "Quote found in source".
- Point at the date conflicts. Say: his CV says director since 2015, the registry says 2017. Both sentences sit side by side. Dossier flags a possible conflict for the analyst and does not decide which is right.
- Point at the role with no end date. Say: it is listed as "end not stated", never as still held.

## 1:20 Pick a date, get the note (screen, 45 s)

- Change the "As of" date to 1 March 2024. Say: what did this person hold that day.
- Point at the grid operator CFO job marked "may be public office". Say: one model call suggests it, the analyst decides.
- Press "Copy file note" and paste it into the editor. Say: documents read, every entry with its quote, the conflicts, the answer for the date, and the limits written in.
- Read the limits line once: taken from the documents provided and not independently checked; no sanctions or watch lists searched; "nothing found" does not mean none exists.

## 2:05 Add your own document (screen, 25 s)

- Under "Add a document", choose Paste text, type two lines such as "Director of Example Ltd from June 2021 to May 2023.", pick CV, press Add.
- Say: it appears in the timeline with its sentence. Files (.txt, .pdf) and web pages work the same way. Documents stay in server memory and are deleted on restart.
- Mention the other tabs in one line: public figure lookup for people on Wikipedia, and asking a question in plain words.

## 2:30 The numbers (screen, 30 s)

- Scroll to Results. Say: TimeQA, the official hard test split, 3,078 questions, same model and same text for every method.
- Dossier answers 47.0% right, hybrid search 39.1%, plain vector search 35.8%. The ranges are 95% intervals.
- Analyst view: how often a method says "no role found" when the page has one. Dossier 7.6%, hybrid 37.4%, vector 46.0%. Lower is better. The cost, shown under "Where it does not win": when there is no answer, Dossier says so less often.
- Say the honest parts: graph facts alone tie on accuracy, the graph build adds cost, and on the secondary news benchmark MultiHop-RAG a stronger hybrid setup wins.
- Say: every number is rerun by `make eval`, or offline from the cache with `make verify`.

## 2:55 Close (face, 10 s)

- Who it is for: compliance and onboarding teams, for every customer, not only famous ones. What they get: a dated timeline with the source sentence for every date, and a note for the file.
- It also runs as an MCP server, so an agent can call the same tools.

## If something fails while recording

- Page shows an error banner: wait 20 seconds and press Try again. The free model quota can run out; the sample case does not need it.
- Adding your own document says the service failed: skip that step and say the sample is the demo.
- Site will not load: use the backup link in the README.
