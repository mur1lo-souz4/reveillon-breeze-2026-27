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
- Comidas e bebidas opcionais preenchidas junto da inscrição, com um item por linha e associadas ao Apto/Torre; o próprio navegador pode editar ou excluir seus itens

O banco SQLite fica em `data/reveillon.db`.

O SQLite em `/tmp` usado no deploy da Vercel é temporário e não garante persistência nem compartilhamento entre instâncias. Configure um banco persistente antes de usar inscrições reais em produção.
