# ZYPhor Salas — Telegram

Bot Telegram conectado à API central do ZYPhor Salas.

## Variáveis da hospedagem

- `TELEGRAM_BOT_TOKEN`: token do bot Telegram.
- `ZYPHOR_API`: URL pública da API ZYPhor Salas.
- `ZYPHOR_API_KEY`: chave interna da API (não colocar no navegador ou em arquivos públicos).
- `TELEGRAM_OWNER_ID`: ID numérico do proprietário no Telegram, para liberar `/painel` e `/owner`.

## Comandos

- `/start`: menu principal.
- `/saldo`: saldo de salas e bônus inicial.
- `/criar`: selecionar modo e registrar sala.
- `!c nome-ou-id`: selecionar modo diretamente.
- `/comprar`: comprar pacotes por Pix.
- `/rotacao`: consultar rotação.
- `/painel`: Owner Panel (somente TELEGRAM_OWNER_ID).

## Pix

O bot gera um Pix copia e cola com o valor e identificador do pedido. O saldo só é creditado depois que o proprietário confere o recebimento e aprova o pedido no Owner Panel do Discord ou Telegram. A confirmação automática exige integração com um provedor de pagamentos e webhook configurados na API.

Os dados persistidos pelo bot ficam em `data.json`. Nenhum token deve ser enviado no chat ou commitado no repositório.
