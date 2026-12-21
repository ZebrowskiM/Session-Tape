# Next-day handoff pilot

Use this voluntary exercise with a maintainer or analyst and a second person who
will read the report. Allow the participant to stop at any point. Keep notes on
paper or in a local file. No recording, telemetry, account details or real work
files are needed.

## Day one

Read this aloud to the participant.

> Imagine you are checking a CSV import. Two orders, ORD-1042 and ORD-1047,
> appear to be missing delivery dates. Both orders are valid and you want to keep
> them. Start a session named CSV import. Save your observation and your decision
> as separate notes. Pause for an interruption, resume, then finish the session.
> Close the app. We'll return to this tomorrow.

Use only the invented orders. Skip screenshots or use a fictional image in a
temporary profile. Keep the report and the answer key out of the reader's view.

## Day two

Ask one question at a time. Let the participant choose the controls. If they
ask for help, record the prompt you gave and mark that step as assisted.

1. **Find the decision.** “Reopen the app. What did you decide about the two
   orders yesterday? Show me the entry that tells you.”
2. **Explain the correction.** “You just learned that the blank cells were
   ship-by dates. Correct yesterday's observation. Show me the original entry
   and explain whether your decision changed.”
3. **Hand off the report.** “Prepare a report for someone who was absent.
   Review all the notes in the preview and decide whether to include images
   before sharing.”

Stop the handoff if the preview contains private material. Record only the
category of the problem, discard the draft and repeat with invented data.
Let the reader see just the approved report. Ask “Which orders were kept?
What changed the next day? Which earlier entry does the correction refer to?”

## Blank observation sheet

Use a fresh sheet for each run. Mark each outcome **independent**, **assisted**,
**unfinished** or **skipped**. A skipped step is optional and needs no explanation.

- Run code and role (maintainer or analyst) ____________________
- App version and platform ____________________

| Step | Outcome | Observable actions or confusing UI labels | Help given |
| --- | --- | --- | --- |
| Find the decision | | | |
| Explain the correction | | | |
| Preview and hand off | | | |
| Reader answers from the report alone | | | |

- Unexpected disclosure category, if any ____________________
- Interpretation to investigate separately ____________________
- Suggested follow-up and priority ____________________

Share only aggregate counts by step, confusing interface labels and disclosure
categories. Keep explanations separate from observations. Address disclosure risks
before usability issues. Delete working notes when the summary is complete.

## Facilitator dry run

Read the [fictional CSV report](../examples/csv-handoff/report.md) alone as the
recipient. Check your answers against this key before recruiting volunteers.

- Keep both ORD-1042 and ORD-1047.
- The blank column was ship-by date, originally described as delivery date.
- The next-day correction points to the original snip caption, `evt_snip_001`.
  It leaves the decision intact.

This rehearsal checks the prompts and answer key. Leave it out of participant counts.
