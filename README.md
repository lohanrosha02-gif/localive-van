# LobiDrive

Inteligência em movimento. Uma marca Flloro Group.

Aplicação de viagens de van em Campina Grande. O site usa o GitHub Pages deste repositório e o projeto Supabase `zcazqbwtqyehwjzihusg`.

## Uso

1. O motorista entra com o e-mail e a senha cadastrados, abre **Passageiros**, confere os pontos de embarque no mapa e ajusta a ordem de busca arrastando a alça de seis pontos dos passageiros (antes de iniciar a viagem). No teclado, use as setas, Home ou End na alça. Em **Otimizar ordem**, o motorista compara e confirma uma proposta pelas ruas, a partir da posição atual, para listas de 2 a 20 passageiros.
2. Ao iniciar a viagem, permite o GPS e mantém a página aberta no aparelho transmissor. A linha roxa acompanha as ruas até o próximo passageiro. A próxima manobra aparece acima do mapa com o nome da rua quando disponível. A previsão incorpora o ritmo observado da van e a espera média medida nas paradas anteriores.
3. Para habilitar **Códigos dos passageiros**, aplique `upgrade-passenger-codes.sql` depois da v6. Aplique também `upgrade-pre-embarque.sql` para liberar os códigos antes da partida. O motorista copia o código de seis números ao lado de cada nome. O passageiro informa somente esse código em **Sou passageiro**. Antes da partida, aparece **Aguardando o início da rota**. A tela acompanha a viagem assim que o motorista a inicia. Cada código vale por até seis horas e perde a validade ao terminar a viagem. Para receber push com o site fechado, o passageiro ativa os avisos durante a viagem.
4. O painel **Relatórios** permite consultar, corrigir e exportar as viagens. A saída automática registra uma parada concluída com embarque a confirmar. A confirmação de embarque ou ausência pode ser feita com o veículo parado ou no relatório.

## Presença na próxima viagem

Em **Passageiros**, escolha **Vai** ou **Não vai** antes de iniciar. A lista é salva na conta do motorista e a rota, a ordem sugerida e os códigos da viagem consideram só quem vai. O cadastro e a posição na lista permanecem. Ao iniciar, a seleção é usada para aquela viagem e todos voltam a **Vai** no planejamento da viagem seguinte.

Em instalações novas, aplique `upgrade-trip-presence.sql` depois de `upgrade-pre-embarque.sql`.

## Ativação do backend existente

A liberação da versão usa a atualização transacional `upgrade-v6.sql` e a Edge Function `van-service` de `supabase/functions/van-service/index.ts`. Aplique no projeto indicado acima com uma conexão administrativa. O SQL contempla a instalação incompleta das versões v3–v5 e pode ser reaplicado. A função usa as credenciais fornecidas pelo ambiente do Supabase. As chaves VAPID são geradas na primeira inscrição e persistidas no esquema privado. Em `supabase/config.toml`, a verificação individual acontece na função para aceitar tanto o motorista autenticado como o convite de passageiro. A credencial administrativa existe apenas no servidor.

Antes da ativação, a interface reconhece o banco anterior e permite ao motorista consultar os passageiros e o histórico e encerrar uma viagem anterior ainda aberta. A ativação libera as escritas e o acompanhamento individual. Uma verificação administrativa de leitura pode consultar as colunas em `information_schema.columns`, as políticas em `pg_policies` e as rotinas em `pg_proc`.

## Mapa e rastreamento

A malha local licenciada sob ODbL cobre a região descrita em [Dados cartográficos](data/fonte.md). O roteador considera o sentido das vias, acessos, barreiras e conversões cadastradas. Para ampliar a cobertura, a operadora pode definir `OSRM_BASE_URL` nos segredos da Edge Function com o endereço HTTPS do próprio serviço OSRM autorizado. A malha local funciona sem essa configuração. O mapa tenta MapLibre com OpenFreeMap e usa Leaflet com mosaicos OpenStreetMap em aparelhos sem WebGL. A busca de endereços combina Photon e o índice local de ruas. Quando a numeração é incerta, o motorista confirma o marcador.

O mapa do motorista pode ajustar o marcador à rota se a precisão, a direção e a continuidade forem compatíveis. O servidor continua usando os pontos originais e rejeita leituras antigas, imprecisas, fora de ordem ou com saltos incompatíveis. A página remove posições com mais de 15 segundos. A chegada automática exige pelo menos quatro segundos de baixa velocidade e boa precisão dentro de 50 m. A saída exige movimento persistente. Intervalos sem sinal ficam sinalizados para revisão. O aviso de 200 m se refere à próxima parada. O horário do aviso é o disparo da aproximação. A aceitação pelo serviço de push é registrada à parte e a apresentação depende do sistema do passageiro.

## Verificação

`npm ci` e `npm test` executam os testes de roteamento, atualização do banco, permissões e fluxo da viagem com PostgreSQL isolado. Os dados usados nos testes ficam fora do projeto de produção.

## Destino final

Antes da viagem, o motorista pode cadastrar um endereço, ajustar o marcador e salvar o destino na sua conta autenticada (preferência `lobidrive_destination` no Supabase Auth). O cálculo local acrescenta esse ponto depois dos embarques; a confirmação de finalização continua manual. O destino não é registrado como passageiro nem gera notificações de embarque. Esta versão não grava o destino em cada registro histórico nem o expõe ao passageiro; isso exigirá uma atualização do banco. A preferência é editável apenas antes da viagem na interface.
