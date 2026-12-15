ClimaSense

Estação meteorológica IoT com ESP32 e BME280, com banco de dados em nuvem e dashboard web. Projeto de TCC do curso Técnico em Desenvolvimento de Sistemas (também entregue na matéria de IoT).

ESP32 + BME280 → Wi-Fi → Firebase Realtime Database → dashboard web (+ Open-Meteo)
O que o sistema faz
Mede temperatura, umidade e pressão e grava cada leitura no Firebase com data e hora (NTP).
Landing page pública (index.html) com as leituras ao vivo da estação, sem login. O painel completo fica em painel.html.
Dashboard com leituras atuais, histórico com gráficos (zoom, exportação CSV) e estado da estação.
A aba Histórico traz a tabela de validação Sensor × Open-Meteo: compara a última leitura da estação com a observação atual da API (temperatura até 1,5 °C, umidade até 6 pontos e pressão ao nível do mar até 3 hPa) e marca cada indicador como dentro ou fora da margem. As margens ficam em CONFIG.margens, no script.js.
Estima a chance de chuva nas próximas 3 horas pela tendência da pressão, umidade e ponto de orvalho, e compara com a previsão da API Open-Meteo.
Recomenda atividades (educação física, eventos, irrigação, pulverização, colheita) com regras que cada conta pode editar e criar (atividades novas valem só para a própria conta). Envia avisos por Telegram ou WhatsApp.
Estrutura
Pasta/arquivo	Conteúdo
sketch.ino	Firmware do ESP32 (versão para simulação no Wokwi; SIMULAR_BME280 = 0 usa o sensor real)
dashboard/	Site estático (HTML, CSS e JS puro + Chart.js), sem etapa de build. index.html é a landing page (landing.css, landing.js); painel.html é o dashboard (script.js, rede.js, perfil.js, agenda.js)
Como rodar o dashboard

Abra dashboard/index.html (a landing page) por um servidor estático, por exemplo:

cd dashboard
python3 -m http.server 8000

As opções (estações, coordenadas, margens) ficam em CONFIG, no início de dashboard/script.js. O navegador não fala com o Firebase: ele chama as funções da pasta dashboard/api (Vercel), que guardam a URL do banco e as chaves em variáveis de ambiente. Para testar sem o Vercel, abra a página com ?demo=1 (dados simulados).

## Agenda de atividades

A aba Agenda (dashboard/agenda.js) importa uma planilha .xlsx, .xls ou .csv (Data, Atividade, Responsável e, opcional, Regra) ou aceita dados colados. A coluna **Regra aplicada** liga cada evento a uma atividade da conta (lista suspensa; quando o nome do evento é igual ao de uma atividade, a regra é preenchida sozinha). A análise cruza cada data com a previsão de 15 dias da Open-Meteo usando os critérios da regra escolhida (sem regra, só a chuva é avaliada). A tabela é guardada sozinha no navegador e volta ao atualizar a página; "Salvar agenda" grava a tabela inteira em `/usuarios/{uid}/agenda` e os dias nas atividades da conta (Firebase), e o Telegram avisa os riscos. Os limites do critério só de chuva ficam em RISCO, no início do agenda.js.

## Publicar no Vercel (sem expor chaves)

1. No Vercel, em Settings > General, deixe o Root Directory como dashboard (a pasta api precisa ficar dentro dela).
2. Em Settings > Environment Variables, crie: FIREBASE_DB_URL (URL do Realtime Database), FIREBASE_API_KEY (Web API Key) e FIREBASE_SERVICE_ACCOUNT (todo o JSON da conta de serviço, gerado em Firebase > Configurações do projeto > Contas de serviço). Nunca coloque esse JSON no Git.
3. Faça o push e confira o site (leituras, login).
4. Só depois, no console do Firebase, cole o conteúdo de firebase-rules.json em Realtime Database > Regras e publique. Isso fecha a leitura pública do banco.
5. No Google Cloud Console (APIs e serviços > Credenciais), restrinja a Web API Key ao seu domínio do Vercel e, se ela já esteve no GitHub, gere uma nova.

Estações e local

O dashboard acompanha uma estação por vez, escolhida no seletor da barra lateral ou ao criar a conta:

Id	Estação	Firmware	Envio
est01	Simulada (Wokwi), aceita comandos	SIMULAR_BME280 = 1	a cada 10 s
est02	Real (ESP32 + BME280 na sala)	SIMULAR_BME280 = 0	a cada 60 s

Cada estação grava em /estacoes/{id}/leituras, então o histórico de uma não se mistura com o da outra. Para acrescentar uma estação, grave o firmware com outro ESTACAO_ID e inclua o id em CONFIG.estacoes no script.js.

No cadastro, o CEP (opcional) é consultado na BrasilAPI (com ViaCEP de reserva) e na Open-Meteo, que devolve coordenadas e altitude. Esses dados ajustam a previsão e a pressão ao nível do mar, recalculada no dashboard a partir da pressão medida (pe). Só nome do local, coordenadas e altitude ficam na conta; o CEP e o endereço não são guardados. Use o CEP do local onde a estação está: a altitude errada desloca a pressão (cerca de 1 hPa a cada 8 m).

Comandos da estação simulada (monitor serial do Wokwi, com Enter): t (modo tempestade), temp 33.5, umid 85, pres 1003 (hPa ao nível do mar) e auto (volta ao automático).

Na estação real (BME280) temperatura, umidade e pressão são lidas do sensor e não há comandos no monitor serial. Biblioteca necessária: Adafruit BME280 (com a Adafruit Unified Sensor). Se o monitor mostrar "o módulo não é um BME280", o chip é um BMP280, que não mede umidade.

Wi-Fi da estação real: crie segredos.h ao lado do sketch.ino com WIFI_SSID_REAL e WIFI_SENHA_REAL (o arquivo está no .gitignore).

Observações
Configure as regras de segurança do Realtime Database; não deixe o banco aberto para escrita.
O token do bot do Telegram fica só no navegador de quem o configura. Use um bot de demonstração.
Os limites das regras de atividades são exemplos e devem ser validados por professores e técnicos da área.

Atividades e agenda: a conta nova começa sem atividades. No cadastro (e depois na aba Regras) a pessoa ativa as atividades recomendadas, cujos critérios são copiados para a conta e podem ser editados, ou cria as suas. É preciso ter pelo menos uma. Cada atividade tem um calendário para marcar os dias agendados do mês. A aba Agenda cruza esses dias com a previsão diária da Open-Meteo (até 15 dias) usando os critérios (Adiar, Atenção, Liberado) da própria atividade; a planilha importada é distribuída pelas atividades pela coluna Regra aplicada (ou, sem ela, pelo nome do evento). Critérios da estação (chance da estação e queda de pressão) não se aplicam a dias futuros.g 

## Regras do Realtime Database (firebase-rules.json)

O arquivo `firebase-rules.json`, na raiz do repositório, é o que deve ser colado em Realtime Database > Regras. Ele faz três coisas:

- `/usuarios/{uid}`: só o próprio dono lê e grava (sem isso o cadastro cria a conta no Authentication, mas o perfil não grava e a pessoa não consegue entrar).
- `/estacoes/{id}/leituras`: o ESP32 só consegue **criar** leituras novas (não altera nem apaga as antigas), em estações `estNN`, e com valores dentro de faixas plausíveis. Leitura falsa fora dessas faixas é recusada.
- Todo o resto: leitura e escrita fechadas ao público. O dashboard lê pelas funções do Vercel, que usam a conta de serviço.

Antes de publicar, teste no **Simulador de regras** do console (uma escrita sem login em `/estacoes/est02/leituras/1700000000` com `t`, `u`, `pe`, `p`, `ts` deve passar; um `t` de 500 deve falhar). Limite que continua: quem conhece a URL do banco ainda consegue gravar leituras *plausíveis* falsas, porque o ESP32 grava sem credencial. A correção completa é o ESP32 enviar para uma função do Vercel (`/api/ingest`) com uma chave do dispositivo, e então fechar `.write` em `/estacoes`.

Se o cadastro mostrar "Sem permissão no Firebase", confira também se as regras antigas não são as do "modo de teste", que expiram depois de 30 dias (aparecem com uma condição `now < ...`).

## Rede de estações (computação distribuída)

Uma conta pode ter várias estações (aba **Rede**, arquivo `dashboard/rede.js`). Cada ESP32 mede e envia por conta própria; a rede junta as leituras e calcula:

- **Consenso:** com 3 ou mais estações vizinhas (até 10 km), quem se afasta da mediana mais que a margem (`CONFIG.margens`) fica fora do valor final. Com 2 estações a rede só avisa que divergem.
- **Valor no ponto de interesse:** média ponderada pelo inverso do quadrado da distância (IDW). Temperatura e ponto de orvalho são levados à altitude do ponto (6,5 °C e 2 °C por 1000 m) e a umidade é recalculada.
- **Tolerância a falhas:** estação sem leitura há mais de 15 min sai do cálculo e a rede continua.
- **Calibração relativa:** desvio de cada estação em relação às vizinhas nas últimas 3 h, com botão para aplicar a correção sugerida (offset salvo na conta).
- **Chance de chuva da rede:** mesma regra da estação única, com a tendência de pressão de todas as estações.

Cada estação da rede guarda em `/usuarios/{uid}/rede/{id}`: `nome`, `lat`, `lon`, `altitude` e `cal` (correção somada às leituras: `t`, `u` e `p`). A altitude e a correção da estação valem também nas telas de estação única. Para ter 3 estações sem hardware, grave o firmware (ou rode o Wokwi) com `ESTACAO_ID` diferentes (est03, est04...). Em `?demo=1` as leituras são simuladas e est04, est08... simulam um sensor descalibrado.

Limites: o cálculo roda no navegador (não nos dispositivos nem no servidor); a calibração relativa só vê erro que os sensores não têm em comum; qualquer conta consegue cadastrar qualquer `estNN`, porque as leituras já são acessíveis por `/api/leituras`.

## Perfil

A aba **Perfil** (`dashboard/perfil.js`) edita nome, perfis de atividade, local da conta (CEP ou coordenadas), estação principal, e-mail e senha, baixa os dados da conta em JSON e exclui a conta. A função `api/auth.js` ganhou as ações `update` (e-mail e senha) e `delete`; o Firebase confere o `idToken` e o dashboard pede a senha atual antes de trocar e-mail, senha ou excluir. Se as regras do banco limitarem os campos de `/usuarios/{uid}` com `.validate`, inclua `rede`, `local` e `criadoEm`. A troca de e-mail pode exigir confirmação por e-mail, conforme a configuração do projeto no Firebase Authentication.

## Landing page e painel

O domínio abre na landing page (`index.html`): apresentação, planos (Escolar e Agricultor) e um cartão com as leituras ao vivo da estação (temperatura, umidade, pressão e gráfico das últimas 3 horas), sem exigir login. O cartão usa a função `/api/leituras` (tenta est02 e, se não houver dados, est01). Quem já tem sessão salva é levado direto ao painel; para ver a landing mesmo logado, use `?site`. Botões: **Entrar** abre `painel.html?entrar=1` (modal de login), **Começar com o Escolar/Agricultor** abre `painel.html?criar=1` (cadastro) e **Abrir o painel sem login** abre `painel.html` como visitante. `?demo=1` funciona nas duas páginas. O `start_url` do `site.webmanifest` aponta para `painel.html`.

## Acesso só com login

Sem conta, o painel não mostra nada: `painel.html` exibe só uma tela de entrada (Entrar / Criar conta), e fechar o modal de login não libera os dados. A proteção também vale no servidor: `/api/leituras` responde 401 para quem não manda um token de conta válido (`Authorization: Bearer ...`, conferido no Firebase Authentication). Por isso `FIREBASE_API_KEY` agora é obrigatória também para essa rota. A landing page mostra só um cartão de exemplo, com dados fictícios. O modo `?demo=1` continua abrindo o painel com dados fictícios, sem servidor.