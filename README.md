# Rustig: calm bike navigation for Amsterdam

A phone-style maps app for cycling. It finds the quickest ride, then the calmest one that isn't more than X% slower.

## Run it
- On a computer: `cd docs && python3 -m http.server 8000`, then open http://localhost:8000
- On a phone: push this folder to GitHub, then Settings > Pages > Deploy from a branch > `main`, folder `/docs`. Open the link in Safari, then Share > Add to Home Screen. After the first visit the map and routing also work offline.

## Files
- `docs/index.html`, `app.css`, `app.js`: the interface, search, directions and riding
- `docs/map.js`: how the map looks. Light and dark colours are in `PAL`
- `docs/router.js`: A* and turn directions. **Tune the feel here:** `STRESS` says how unpleasant each kind of road is, `BUMPY` is for cobbles
- `docs/sw.js`: offline copy. Raise the number in `CACHE` whenever you change a file
- `docs/data`: built map data
- `pipeline/build_map.py`: rebuilds the data (about 5 minutes)

      pip install osmium shapely scipy numpy
      python3 pipeline/build_map.py Amsterdam.osm.pbf amsterdam_fietsnetten.geojson docs/data

## Data
- Streets, water, buildings, addresses: © OpenStreetMap contributors (ODbL), from https://download.bbbike.org/osm/bbbike/Amsterdam/
- Bike network and road types: Gemeente Amsterdam, https://maps.amsterdam.nl/fietsnetten/
- Map drawing: MapLibre GL JS 5.24.0 (licence in `docs/vendor`)
