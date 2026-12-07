# Campus Assistant — demo walkthrough

Load the demo data with `npm run demo` and remove it with `npm run demo -- --remove`. The demo data is written straight to the database, so nobody receives Telegram messages when it loads. Your own tasks and meetings are not touched.

To sign in:

- **Principal:** send `/dashboard` to the bot, or run `npm run dashboard:link -- 1001`.
- **PA:** run `npm run dashboard:link -- 1002`.

The browser keeps one sign-in at a time, so open the PA in a private window to see both roles side by side.

## What the demo contains

| | |
| --- | --- |
| Tasks | 20 across 10 departments: open, acknowledged, in progress, needs help, done, cancelled, overdue, due today, due this week |
| Principal's messages | One message split into 4 items: two names shared by two people each, one clear match, one with no match. Plus one voice note that failed |
| Requests for more time | 2 waiting (Suresh Babu, Farhana Begum) and 1 already approved |
| Meetings | **HoDs weekly review**: approved last week, tasks created, next meeting tomorrow with carried-forward items. **Exam cell review**: AI draft, one action item still needs a person picked. **Placement committee**: waiting for the Principal's approval, plus one scheduled later this week |
| Office updates | 3, one marked important |
| Extra staff | EEE HoD, Librarian, Placement Officer |

## Page by page

### Dashboard (both roles)
- **Banner:** a welcome with your name and ID.
- **Quick actions:**
  - **Assign Task** opens the new-task form.
  - **Meetings** shows a badge when minutes need you.
- **At a glance:** open, overdue, done this week and high-priority counts. Click any tile to filter the task list.
- **Requests for more time:** appears when someone is waiting. Try **Approve** on Suresh Babu's request.
- **Principal:** department progress chart, escalations and high-priority tasks, upcoming deadlines, calendar, updates from the PA, recent activity.
- **PA:** items waiting for review in the Principal's messages, plus the same deadlines and calendar.

### Assign a task (both roles)
Click **＋ New task**, search a person by name, ID or department, then **＋ Add another person** to give the same task to several people. Each person gets their own copy on Telegram, with "Together with: …".

### Review inbox (PA)
- Open the Principal's message about the timetable clash report:
  - **Ravi Kumar:** two people match (CSE 2041 and Mechanical 2046). Nothing is pre-selected; pick one and **Assign**.
  - **Priya Sharma:** also two matches. One card shows "Chosen 2× before", which comes from the remembered choices.
  - **Meena:** a single match in Accounts.
  - **"someone from transport":** no match. Use **Someone else…** to search.
- Edit the title, deadline or priority before assigning, or **Dismiss** an item.
- The failed voice note shows a **Retry** button.

### Tasks (all, overdue, escalations, completed)
- Filter by status, department and priority, or search.
- Click any row to see the full history: who created it, every status change, notes and extensions.
- In that panel you can edit the task, reassign it, send a reminder (sent on Telegram) or cancel it.

### Follow-ups (PA)
- Requests for more time come first. Approving moves the deadline and tells the person.
- Then come overdue tasks, tasks where someone asked for help, tasks due in the next 48 hours, and tasks not acknowledged for over a day.
- Each row has a ⏰ **Remind** button.

### Meetings & minutes
- **Tabs:** Upcoming / Minutes in progress / Approved minutes.
- **🎙️ Start a meeting now** opens a new meeting and lets you record straight away.
- **＋ Schedule meeting** takes a title, series, date and time, attendees and an agenda. Attendees are told on Telegram.
- **Upcoming "HoDs weekly review":**
  - The agenda and the **Carried forward** list are the unfinished tasks from last week.
  - **🎙️ Record with microphone** saves every 10 minutes, so a long meeting isn't lost.
  - You can also upload a recording or type notes, then click **✨ Draft minutes with AI**.
- **"Exam cell review" (draft):**
  - The crux, key points, decisions, open questions and points for the next meeting are all editable.
  - Action item 2 heard "Priya Sharma" and two people match, so you pick one. You can select several people for one item.
  - As the PA, click **Send to Principal for approval**.
- **"Placement committee" (waiting for approval):**
  - As the Principal, click **✅ Approve & send**.
  - Each action item becomes a task for each chosen person.
  - Each task message on Telegram names the meeting, its series and when it was held.
  - The minutes go to every attendee.
- **Approved "HoDs weekly review":**
  - Read-only minutes and the tasks they created.
  - **Schedule the next meeting** copies the attendees and builds the agenda from unfinished work.

### Departments and Reports
- **Departments:** each department's completion rate against the 75% target, with drill-down to its tasks.
- **Reports:** totals, on-time rate, a per-person table and a **Download CSV** button.

### Updates
- Post a note to the office feed.
- Marking it **Important** also sends it to the Principal on Telegram.

### Staff directory
- Every person with a unique ID, department, designation, role, masked mobile number, Telegram status and open tasks.
- **＋ Add staff** and **Edit**: change the name, department, designation or mobile number, deactivate someone, or reset their Telegram link.
- The PA can edit staff. Only the Principal can add or change a PA.

## Telegram (staff, PA and Principal)

| Who | What to try |
| --- | --- |
| Principal | Send a voice note or type "Ask Meena to send the budget by Friday". It lands in the PA's inbox |
| Principal / PA | `/minutes` → pick a meeting → send voice notes → `/done` drafts the minutes |
| Principal / PA | `/assign Ravi Teja prepare IQAC report by Monday`, `/pending`, `/dashboard` |
| Staff | `/start` → share phone number. Any tasks already waiting arrive at once |
| Staff | Buttons on each task: 👍 Acknowledge · 🆘 Need help · ✅ Done · 🗓️ Need more time |
| Everyone | `/mytasks`, `/help` |

Daily messages (Monday–Saturday, holidays skipped):

| Time | Who | Message |
| --- | --- | --- |
| 08:30 | Principal | Morning brief |
| 09:00 | PA | Morning to-do |
| 09:05 | Staff | Overdue and due-today tasks |
| 17:00 | Staff | Tasks due tomorrow |
| 18:00 | PA | End-of-day summary |

Send one now with `npm run job -- principal-brief` (also `pa-morning`, `pa-evening`, `staff-morning`, `staff-evening`).
