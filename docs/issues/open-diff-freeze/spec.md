# Open diff freezes the app

**Open diff** shows every pending change in the workspace, including new files. A workspace with 33 new CSV and JSON files produced a 24 MB diff of 442,000 lines, and drawing all of them froze the app for more than a minute.

- Opening a diff keeps the app responsive whatever its size.
- New files that would make a diff too large are left out, and the panel says how many.
- A diff that could not be loaded says so instead of "No changes".
- Selecting a new folder in the file list shows the files in it.
