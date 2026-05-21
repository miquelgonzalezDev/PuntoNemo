"""Smoke test directo al NASA TAP para verificar la query corregida."""
from urllib.parse import urlencode
from urllib.request import Request, urlopen

adql = (
    "SELECT TOP 5 pl_name, hostname, pl_rade, disc_year "
    "FROM pscomppars "
    "WHERE LOWER(pl_name) LIKE LOWER('%kepler%') "
    "ORDER BY disc_year DESC"
)
url = ('https://exoplanetarchive.ipac.caltech.edu/TAP/sync?'
       + urlencode({'query': adql, 'format': 'json'}))
print('URL:', url)
r = urlopen(Request(url, headers={'User-Agent': 'NemoApp'}), timeout=20)
print('status:', r.status)
print(r.read().decode()[:500])
