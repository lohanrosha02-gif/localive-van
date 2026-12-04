# Malha de ruas de Campina Grande

© [Colaboradores do OpenStreetMap](https://www.openstreetmap.org/copyright). A base derivada [campina.json.gz](campina.json.gz) é distribuída sob a [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

Extrato [Geofabrik Nordeste](https://download.geofabrik.de/south-america/brazil/nordeste.html) de 3 de dezembro de 2026, 23h00 UTC. O recorte cobre a área urbana de Campina Grande e arredores, entre 7,38° S e 7,10° S e entre 36,08° O e 35,70° O. O roteamento roda no aparelho e calcula trajetos para veículos leves pelas vias cadastradas. A previsão usa velocidades estimadas por tipo de via e considera as paradas na ordem de busca. O tempo de embarques futuros e o trânsito ao vivo ficam fora da estimativa.

Para atualizar a base, execute `python scripts/build-roads.py nordeste-latest.osm.pbf data/campina.json.gz` com python-osmium instalado, confira os testes de rotas e atualize a data do extrato.
