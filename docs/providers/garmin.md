# Garmin

O Genki usa a [Garmin Connect Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/) para acessar os dados da sua própria conta. Crie a chave nas [configurações do Garmin Connect](https://connect.garmin.com/app/settings/personalApiToken). O login e qualquer verificação em duas etapas acontecem no Garmin Connect.

## Configuração

1. No `.env`, defina `DATA_ENCRYPTION_KEY` com 32 bytes aleatórios em Base64. Gere o valor com `openssl rand -base64 32` e guarde uma cópia em local seguro para conseguir ler os dados existentes após restaurar um backup.
2. Antes de usar uma conta real, configure um `APP_SECRET_KEY` próprio, use uma conta Genki com senha privada e mantenha o ambiente local em uma rede confiável. Use HTTPS se publicar o Genki.
3. Aplique as migrations com `bun run db:migrate`. Se estiver rodando a stack completa em Docker, use `docker compose up -d --build` e `docker compose exec api bun --cwd packages/database migrate`.
4. Em **Garmin Connect** na web do Genki, entre com sua conta Genki, informe a chave Garmin e clique em **Conectar Garmin**.

## Sincronização

Clique em **Sincronizar** para ler os últimos sete dias ou informe um intervalo de até 31 dias. A integração importa passos, frequência cardíaca em repouso, duração do sono e resumos de atividades. Os registros existentes são atualizados por conta e identificador de origem. Cada tentativa fica registrada em um lote de importação. O lote também guarda o payload criptografado quando a sincronização termina com sucesso.

O Genki guarda a chave pessoal e o token de acesso criptografados e solicita um novo token quando o atual expira. Para renovar uma chave expirada, gere outra na Garmin e use **Atualizar chave** no Genki. **Desconectar Garmin** apaga as credenciais locais e preserva o histórico. Para revogar a chave na Garmin, exclua-a nas configurações do Garmin Connect.

Esta entrega cobre sincronização manual. Agendamento, detalhes de estágios do sono, arquivos FIT e gráficos ficam para incrementos seguintes. O contrato HTTP da Garmin está na [referência OpenAPI](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/).
