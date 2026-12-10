# Malha de ruas de Campina Grande

© [Colaboradores do OpenStreetMap](https://www.openstreetmap.org/copyright). A base derivada é distribuída sob a [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

O recorte cobre a área urbana de Campina Grande e arredores, entre 7,38° S e 7,10° S e entre 36,08° O e 35,70° O. O GitHub Actions verifica diariamente o [extrato da Paraíba do OpenStreetMap France](https://download.openstreetmap.fr/extracts/south-america/brazil/northeast/) e usa o [extrato Geofabrik Nordeste](https://download.geofabrik.de/south-america/brazil/nordeste.html) como segunda fonte. A automação testa a malha e publica os dados na [branch road-data](https://github.com/lohanrosha02-gif/localive-van/tree/road-data/data). Se a atualização falhar, a última base validada fica disponível. A [cópia de reserva](campina.json.gz), empacotada com o site, usa o extrato de 3 de dezembro de 2026, 23h00 UTC.

O motor calcula trajetos para veículos leves no aparelho. A estimativa usa velocidades previstas por tipo de via, o ritmo observado pelo GPS e o tempo médio medido nos embarques anteriores. Alterações e bloqueios que ainda não constam na malha podem afetar o trajeto. A estimativa considera a ordem de embarque e não usa trânsito ao vivo.

A [automação](../.github/workflows/update-roads.yml) também pode ser executada com **Run workflow** no GitHub Actions. Para gerar a base localmente, use `python scripts/build-roads.py nordeste-latest.osm.pbf data/campina.json.gz` com python-osmium e execute `node --test tests/roads.test.js tests/roads-worker.test.js`.
