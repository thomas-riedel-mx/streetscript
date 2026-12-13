# Streetscript

Your town, written in its own street names.

Streetscript draws a poster of any place on which no lines are drawn at all: every street is its own
name repeated along the street, parks and lakes are filled with their names, and the sea is written
in the sea. The result is a vector file you can print at any size.

Status: working prototype (drawing core, demo city, place search, three colour themes, SVG and PNG
download). Built for the AWS "Amplify Your Ideas" competition.

## How it works

1. Map data comes from OpenStreetMap through the public Overpass API (or from the bundled Monaco demo).
   A second public server is asked when the first has not answered after four seconds, and every
   place is kept in the browser (IndexedDB), so it is fetched only once.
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

## Run it

```
npm install
npm run dev        # the app on http://localhost:5173
npm test           # checks of the drawing core against the demo city
npm run render:demo   # writes out/demo-<theme>.svg
```

## Data and licences

- Map data © OpenStreetMap contributors, available under the Open Database License (ODbL).
  The demo file `public/demo/monaco.json` is an extract of OpenStreetMap data.
- Typeface: Barlow Condensed, SIL Open Font License.
- Code: MIT, see `LICENSE`.
