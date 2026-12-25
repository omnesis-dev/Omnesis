---
"omnesis": minor
---

Add an experimental Google Activity source. It imports what Google keeps for an account through Google's Data Portability API: Search, YouTube, Maps, Play and Shopping activity, Chrome history and bookmarks, starred and labeled places, My Maps, saved lists, Maps reviews, YouTube subscriptions and playlists, and Play purchases. Each lands in an analytics table and in documents (a day of activity, a list, a review, a month of purchases). Google offers this API to accounts in the European Economic Area, Switzerland and the United Kingdom. The source needs an OAuth client of your own with the Data Portability API enabled, and the collector offers it only with `OMNESIS_EXPERIMENTAL=1`.

Google ends this access on a date chosen at sign-in, at most 180 days out. The source shows the date, warns ahead of it with a link to renew at Google, and asks for a new sign-in once it has passed. A change appears about a day after it happens, because Google builds one export per kind of data per day.
