# Schedules

A schedule prints a job at a time of day, on chosen weekdays. The job is any
job that prints (see [mqtt.md](mqtt.md)) or one of your own tools with values
([tool.md](tool.md)). Schedules are kept on the printer and run with no browser
open; the printer needs its clock (it gets it from the internet, or from the
website when it's on its own network).

```json
{
  "schedule": 1,
  "id": "fredagsindkob",
  "title": "Indkøbsseddel om fredagen",
  "time": "16:00",
  "days": ["fri"],
  "job": { "kind": "tool", "tool": "indkob", "values": { "store": "irma" } }
}
```

| Key | | |
| --- | --- | --- |
| `schedule` | required | `1` |
| `id` | required | 1-15 of `a-z`, `0-9`, `-` (not first). Saving one with an id that exists replaces it. |
| `title` | | Shown on the website, up to 63 bytes. |
| `time` | required | `"07:00"` (also `"7:00"`, `"7.30"`, `"0730"`). |
| `days` | | `"daily"` (default), `"weekdays"`, `"weekend"`, or a list of `"mon"` … `"sun"`. |
| `on` | | `false` keeps the schedule but pauses it. |
| `job` | required | The job, without `id`. A tool job's tool must be on the printer when the schedule is saved. |

At most 16 KB per schedule (put big documents in a tool), 20 schedules, 32 KB in all.

## When it prints

Like the morning paper (ADR 0017): at the time, or when the printer comes on
within 2 hours after it. If printing fails (paper out, cover open) it tries
again every 5 minutes inside those 2 hours; after that the day is skipped
rather than printing at an odd hour. Saving a schedule starts it fresh: if its
time today has passed by less than 2 hours, it prints now.

Each run's job id is `plan-<id>-<MMDD>`; its results go to `<prefix>/result`
like any job's.

## Over MQTT

| Job | Message |
| --- | --- |
| Save | `{"id":"s1","kind":"schedule-save","schedule":{ ...the schedule... }}` → `saved` / `rejected` (reason in `detail`) |
| Delete | `{"id":"s2","kind":"schedule-delete","schedule":"fredagsindkob"}` → `saved` / `rejected` |

The schedules are retained on `<prefix>/schedules`: `{"schedules":[ ... ]}`.
Console: `schedules`. The morning paper keeps its own settings (`morning-time`,
`morning-parts`) for now.
