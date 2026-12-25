# Rustig: calm bike routing for Amsterdam

A* bike routing over Gemeente Amsterdam's Plusnet/Hoofdnet Fiets data (CC-BY), weighted by infrastructure type and surface.

- `pipeline/build_net.py`: turns the city's FIETSNETTEN GeoJSON into a routable graph (`net.json`). It snaps T-junctions, clusters nodes within 1.5 m, bridges gaps under 12 m, and marks long IJ links as ferries.
  `pip install shapely scipy numpy && python pipeline/build_net.py fietsnetten.geojson docs/net.json`
- `docs/index.html`: the app (MapLibre on CARTO dark/light OSM basemaps, A* in plain JS, 3D ride mode).

## Run it
- Locally: `cd docs && python3 -m http.server 8000`, then open http://localhost:8000. Opening the file directly won't work, because it fetches `net.json`.
- On your phone: push to GitHub, then Settings → Pages → Deploy from a branch → `main`, folder `/docs`. You get a URL like `https://<you>.github.io/bike-amsterdam/` that works on your iPhone, with the full street map.
