---
"omnesis": minor
---

Add an experimental Google Activity source. It imports the activity Google keeps for an account (Google Search, YouTube, Maps, Play and Shopping) through Google's Data Portability API, as an analytics table and one document per product and day. Google offers this API to accounts in the European Economic Area, Switzerland and the United Kingdom. The source needs an OAuth client of your own with the Data Portability API enabled, and the collector offers it only with `OMNESIS_EXPERIMENTAL=1`.

Google ends this access on a date chosen at sign-in, at most 180 days out. The source shows the date, warns ahead of it with a link to renew at Google, and asks for a new sign-in once it has passed. Activity appears about a day after it happens, because Google builds one export per product per day.
