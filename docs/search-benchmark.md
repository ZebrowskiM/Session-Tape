# Benchmark archive search

From the repository root, run the following in a graphical desktop session after `npm ci`. Allow the archive window to stay visible while it runs.

```sh
npm run benchmark:search
```

This builds the checkout and seeds a fresh temporary profile through the normal store API. It creates 100 finished sessions of 100 notes each, including a PNG whose caption was edited during the first session. The wording, note IDs and relative event order are reproducible. Session IDs and recording times come from the store on each run. The command removes the profile on exit.

For the store measurements on a machine without a display, run `npm run benchmark:search -- --store-only`. To test a packaged build, set `SESSION_TAPE_PACKAGED_EXECUTABLE` to the full path of the Session Tape executable made from the checkout, then run the full command. The store measurements always use the checkout's Node runtime.

## What the command checks

| Search | Filters | Expected cards | Target checked |
| --- | --- | ---: | --- |
| `Reviewed` | All sessions and entry types | 10,000 | First page of 10 |
| `zebracase` | All sessions and entry types | 1 | Event 62 in **CSV audit 80**, “Reviewed order 60 for batch 80 zebracase” |
| `historicalcaption` | Image captions | 1 | Event 2 in **CSV audit 0**, the original caption before the edit to “Reviewed order 0 for batch 0” |
| `Reviewed` | **CSV audit 99**, Text notes | 100 | First page of 10 text notes from that session |

Every sample checks the match count and first-page size. In desktop mode the runner also opens both one-result searches by keyboard and verifies the session title, selected timeline marker and recorded wording. A mismatch fails the command.

Each query gets one first measurement and ten repeats. Times are milliseconds. The median and maximum cover the ten repeats. Compare runs with the same build type and display configuration. [Original 10,000-note baseline](https://github.com/ZebrowskiM/Session-Tape/pull/41)

- **Store time** covers one complete `Store.snapshot` call, including search, note versions and session options. Each query starts with a newly opened store. Database opening and fixture generation are outside the timer. The OS file cache can already be warm.
- **Visible time** starts when the archive dispatches a search input event. It ends two animation frames after the expected count and rows reach the DOM, giving Chromium a paint opportunity. Each query starts in a fresh Electron process after the initial archive view loads. A zero-match search separates samples so the previous page cannot satisfy the check. This measures whole-query updates. Physical key presses and compositor presentation have separate timing.

The JSON records the checkout revision, archive size in bytes, CPU, memory, OS, runtime versions, match counts and first/median/maximum timings. For a packaged run, record the package's source revision if it differs from the checkout. Report observed timings with the machine details so other contributors can repeat the comparison.

## Recorded development run

On December 8, 2026, commit `2502e96` produced a 7,360,512-byte archive. The development build ran in a 1440 × 900 X11 virtual display on Linux x64 6.18.64 with an AMD EPYC 9V74 host, 3 visible logical CPUs and 9.7 GiB of RAM. Node was v24.22.3, Electron was 45.4.1 and both runtimes reported SQLite 3.54.1. Each cell gives the first lookup, then the median and maximum of ten repeats.

| Query | Matching cards | Store (ms) | Visible (ms) |
| --- | ---: | ---: | ---: |
| Common word | 10,000 | 77.8 / 71.9 / 120.6 | 128.2 / 122.6 / 150.0 |
| Rare word | 1 | 3.5 / 2.8 / 3.2 | 34.8 / 27.1 / 44.1 |
| Historical caption | 1 | 4.9 / 2.6 / 3.4 | 38.2 / 35.7 / 40.6 |
| One session, text notes | 100 | 28.0 / 22.6 / 24.5 | 55.4 / 71.8 / 80.2 |

## Measure typing and cross-window refresh

1. Generate a disposable profile with `npm run benchmark:search -- --store-only --keep-profile`. Copy the printed path and open that profile using `npm start -- --user-data-dir="PATH_FROM_OUTPUT"`.
2. For typing latency, open the archive's Chromium DevTools Performance panel. Start a recording, focus **Search**, type `zebracase` one key at a time at a steady pace, wait for one result and stop recording. In the Interactions track, record keyboard interaction durations from input to next paint. Also record when the final result appeared. Repeat with the same typing pace, window size, display refresh rate and CPU throttling setting.
3. For cross-window refresh, start a session titled **Refresh check**, open the quick-note panel and arrange both windows side by side. In the archive, search for `refreshprobe`. Record both windows at a known frame rate. In the panel, save a note such as `refreshprobe 01` using the Save button. Count frames from the button press to the first frame containing the matching row in the archive. Multiply frames by 1,000 and divide by the recording frame rate for milliseconds. Repeat with numbered notes so each new row is identifiable. Record display and capture rates, first/median/maximum, and any missed updates.
4. Close the app and remove the generated profile when finished. Generate a fresh one before comparing another build.
