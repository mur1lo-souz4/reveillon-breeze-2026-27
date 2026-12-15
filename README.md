# reveillon-breeze-2026-27

Site funcional do Réveillon dos Moradores — Breeze Residence 2027.

## Executar localmente

```powershell
Copy-Item .env.example .env
npm.cmd start
```

Abra http://localhost:3000.

As áreas implementadas são:
- Inscrições com vagas, fila de espera e cancelamento; o responsável e cada acompanhante informado contam para as vagas
- Comidas e bebidas opcionais preenchidas junto da inscrição, com um item por linha e associadas ao Apto/Torre; alterações e cancelamentos exigem a chave individual do cadastro

Localmente, os dados ficam em `data/reveillon.db` e continuam disponíveis entre reinicializações. As atualizações de estrutura adicionam apenas colunas/índices ausentes; não recriam nem limpam as tabelas.

## Persistência na Vercel

O sistema usa um banco SQLite local durante o desenvolvimento. Na Vercel, o sistema de arquivos não é persistente; para habilitar gravações e listas compartilhadas, conecte um banco Turso/libSQL persistente e configure `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN` nas variáveis de ambiente do projeto Vercel (Production, Preview e Development conforme necessário). Não coloque o token no repositório nem o envie pelo chat. Depois, faça um novo deploy.

O esquema é inicializado sem apagar tabelas existentes. Se já houver inscrições em outro banco, faça a migração dos dados antes de trocar a URL; os dados guardados no `/tmp` da Vercel não podem ser tratados como persistentes nem migrados automaticamente. Enquanto a configuração remota estiver ausente, o site pausa cadastros e indica que listas e dados não estão disponíveis.

## Gerenciamento dos próprios registros

Como os participantes não têm contas individuais, cada inscrição recebe uma chave de gerenciamento aleatória, mostrada uma única vez após o cadastro. A chave não é salva pelo site: copie-a e guarde-a fora do navegador. Para alterar um item ou cancelar a inscrição, será necessário informar a chave e usar o mesmo aparelho e perfil do navegador. Assim, compartilhar o perfil do navegador não basta para alterar registros sem a chave. Não há recuperação da chave perdida.

## Administração

A área restrita fica em `/admin`. Configure `ADMIN_EMAIL`, `ADMIN_PASSWORD` e `ADMIN_SESSION_SECRET` como variáveis de ambiente do servidor (na Vercel, configure-as como Production secrets e faça um novo deploy). Use uma senha com pelo menos 12 caracteres e um segredo de sessão aleatório com pelo menos 32 caracteres. Para autorizar contas adicionais com senhas independentes, configure `ADMIN_ADDITIONAL_USERS` como um secret JSON array, por exemplo `[{"email":"admin@example.com","password":"uma-senha-forte-com-12+"}]`. Não salve credenciais no repositório nem as envie em mensagens. As contas autorizadas podem ver os nomes dos acompanhantes, cancelar inscrições, excluir itens de comida/bebida e limpar todas as inscrições e os itens associados. A limpeza pede confirmação explícita e é permanente. Os nomes de acompanhantes não são mais expostos na lista pública.
