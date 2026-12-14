# Streetscript

Your town, written in its own street names.

Streetscript draws a poster of any place on which no lines are drawn at all: every street is its own
name repeated along the street, parks and lakes are filled with their names, and the sea is written
in the sea. The result is a vector file you can print at any size.

**Live app:** https://streetscript.amplify.app

**Demo video (1:50):** https://youtu.be/lB83q0mEIH8

**Competition entry with the write-up:** https://builder.aws.com/project/3NRE5z58WyhGUFjkvGXOkbPqJkm/streetscript-a-city-poster-with-no-lines-on-it-only-street-names

Made for the AWS **Amplify Your Ideas** competition · `#AWSAmplifyCompetition` · category
`#personal-expression`. It runs on the new AWS Amplify (Gen 3) on the free Basic plan: static site,
a small server behind `/api`, and a managed Postgres backend.

- How the Amplify skill of the AWS Agent Toolkit was installed and used: [docs/AGENT_TOOLKIT.md](docs/AGENT_TOOLKIT.md)
- What it costs to run: [Cost](#cost)

## How it works

1. Map data comes from OpenStreetMap through the public Overpass API (or from the bundled Monaco demo).
   Every place is fetched once and then kept, for all visitors in the shared library (below) and
   for the visitor in the browser (IndexedDB).
2. Pieces of the same street are joined into long runs; at forks the straightest continuation wins.
3. Each run is clipped to the poster, simplified, split where the reading direction would turn
   upside down, and oriented so that the name reads left to right.
4. The name is repeated as often as fits, and the letter spacing is set so that the text ends exactly
   where the street ends. Text widths come from the real font file, so the layout is identical in the
   browser and in the tests.
5. Streets are painted from small to large, each on a band in the paper colour, so that a large
   street cuts cleanly through the smaller ones: the weave you see at crossings.
6. Before a name is written, the space is checked: a street that would run alongside text that is
   already there is set smaller, or left out if even that does not fit. Crossings are allowed.
7. Streets without a name become a row of dots (still type, not a line). Districts are written large
   and pale underneath; sights, squares and stations get a small label where nothing else is written.
8. Coastlines are closed into sea polygons along the poster frame (OpenStreetMap keeps the water on
   the right-hand side of a coastline).

## The shared library

Map data for a place nobody has drawn before comes from the public OpenStreetMap servers and takes
between 3 and 40 seconds, depending on how busy they are. So every place is fetched once and kept for all visitors:

- `server/` is a small Node.js server behind `/api`, hosted by AWS Amplify next to the static site.
  `GET /api/map?lon=&lat=&w=&rank=` answers from the library, or fetches the place itself, stores it
  and answers. `GET /api/stats` gives the size of the library.
- The library is one table in the app's Amplify backend (managed PostgreSQL), created by the file in
  `migrations/`. Row level security is on and the table has no grant and no policy: the public Data
  API cannot read or change it, only the server code can. The server logs in without a stored
  password; the platform signs the login.
- The server refuses questions the app itself would never ask, fetches at most 90 new places per
  hour, and drops the entries unused for longest when the library reaches 400 MB.
- The browser never depends on it. It keeps its own copy of the places it has drawn, and when the
  library fails or needs longer than 8 seconds it asks the public servers itself, as before.

## Run it

```
npm install
npm run dev        # the app on http://localhost:5173
npm test           # checks of the drawing core, the server rules and the SQL (in-process PostgreSQL)
npm run render:demo   # writes out/demo-<theme>.svg
npm run build      # site into dist/, server into build/server.mjs
```

Deploying to AWS Amplify (`aws amplifygen3 deploy`) builds both, packages them with
`@aws-amplifygen3/adapter-nodejs` and applies the migration. Locally `npm run dev` has no `/api`,
so the app goes straight to the public map servers.

## Cost

Nothing, as long as the app stays inside the free Basic plan of AWS Amplify. The plan has no
overage: when an allowance is used up, Amplify pauses that part instead of sending a bill
([Amplify pricing](https://docs.aws.amazon.com/amplify/latest/userguide/pricing.html), read on
13 December 2026). What that means for this app:

- The backend is paused after 7 days without use, or when its monthly compute allowance or 1 GiB
  of storage per database is reached. The app then keeps working without the shared library.
  The library is capped at 400 MB by the server.
- The site itself stops being served for the rest of the month after 100 GB or 1 million requests.
- Builds and the `/api` server share 5 vCPU-hours a month; answering from the library takes
  the server about 15 milliseconds.

Map data and place search come from volunteer-run OpenStreetMap services at no charge. The shared
library exists to ask them as rarely as possible.

## Data and licences

- Map data © OpenStreetMap contributors, available under the Open Database License (ODbL).
  The demo file `public/demo/monaco.json` is an extract of OpenStreetMap data.
- Typeface: Barlow Condensed, SIL Open Font License.
- Code: MIT, see `LICENSE`.
