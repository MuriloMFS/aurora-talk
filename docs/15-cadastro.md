# 15 — Cadastro igual ao dos apps de comunidade grandes

Meta: o mesmo fluxo de cadastro e entrada que o Discord oferece. A referência é só o comportamento: nada de código, texto, imagem ou identidade dele.

## Como está hoje (1.17)
- **Campos:** usuário, nome de exibição (opcional) e senha (mínimo de 8 caracteres), numa aba ao lado de "Entrar".
- **Usuário:** o formato e a disponibilidade só são conferidos depois de clicar em "Criar conta".
- **Sem e-mail:**
  - quem esquece a senha só recupera a conta com os códigos de recuperação;
  - esses códigos ficam escondidos em Configurações → Segurança.
- **Faltam:** data de nascimento, termos de uso e privacidade, e proteção contra cadastro em massa (o único limite é de 10 tentativas por minuto, dividido com o login).

## Como fica (paridade)

### Tela de cadastro (página própria, com "Já tem uma conta? Entrar")
1. **E-mail** (obrigatório): formato conferido, sem repetir conta.
2. **Nome exibido** (opcional): como aparece para os outros; pode ter acento, espaço e emoji. A dica explica que dá para mudar depois.
3. **Nome de usuário:**
   - **sugestão:** ao entrar no campo, já vem sugerido a partir do nome exibido;
   - **disponibilidade ao vivo:** a resposta "disponível" ou "já em uso" aparece enquanto a pessoa digita, com sugestões livres;
   - **formato ajustado ao digitar:** maiúsculas viram minúsculas e caracteres não aceitos são avisados na hora;
   - **regras:** sem ponto repetido, nem no começo ou no fim, e sem nomes reservados (`aurora`, `admin`, `suporte`, `sistema`, `todos`, `aqui`…).
4. **Senha:**
   - mostrar e ocultar;
   - aviso de Caps Lock;
   - indicador de força com o motivo;
   - o servidor recusa as senhas mais comuns e as que contêm o usuário ou o e-mail.
5. **Data de nascimento:** dia, mês e ano em seletores.
   - Menores de 13 anos não criam conta, e a mensagem diz o motivo.
   - O servidor guarda a data, que não aparece para ninguém.
6. **"Pode me mandar e-mails com novidades"** (opcional, desmarcado).
7. **Botão "Continuar"** e, logo abaixo, "Ao se cadastrar, você concorda com os Termos de uso e a Política de privacidade", com links para as páginas no site.

### Depois de "Continuar"
- **Proteção contra robôs, sem serviço de terceiros:**
  - campo invisível que só robô preenche;
  - limite de contas novas por IP (separado do login);
  - quando o tráfego parecer suspeito, um desafio de prova de trabalho que o app resolve sozinho em ~1 s, sem enquete de imagens nem rastreador.
- **A conta já entra.**
  - Uma faixa no topo avisa "Confira seu e-mail" e oferece "reenviar".
  - O e-mail traz um link que confirma a conta.
- **Conta não confirmada:**
  - usa o app normalmente;
  - não entra em servidores cujo dono exigir "e-mail confirmado" (nível de verificação, nas configurações do servidor);
  - não troca o e-mail sem a senha.
- **Primeiros passos:** foto opcional, depois "entrar com convite" ou "criar servidor", em vez de cair numa tela vazia.

### Entrar e recuperar
- **Entrar** com e-mail ou nome de usuário, mais a senha. A verificação em duas etapas continua igual.
- **"Esqueci a senha":** manda um link por e-mail, válido por 1 hora e de uso único. Ao trocar a senha, as outras sessões saem.
- **Login de lugar novo** (aparelho e rede nunca vistos): e-mail "foi você?", com link para encerrar a sessão.
- **Códigos de recuperação:** continuam opcionais, em Segurança, para quem perder o acesso ao e-mail.
- **Contas que já existem sem e-mail:** uma faixa pede para adicionar e confirmar o e-mail, sem bloquear o uso.

### Minha conta
- Ver o e-mail mascarado (`mu•••@gmail.com`) e trocá-lo, com a senha e um link enviado ao endereço novo.
- Trocar o nome de usuário, no máximo 2 vezes por hora.
- Desligar os e-mails de novidades.

### Termos e privacidade
- Páginas no site (`/termos`, `/privacidade`) com um rascunho em pt-BR do que o Aurora realmente faz:
  - dados guardados e por quanto tempo;
  - sem anúncios e sem rastreadores;
  - como apagar a conta.
- O texto precisa de revisão jurídica antes de valer.
- A versão aceita fica gravada na conta.

### Testes
- **Lógica pura:** sugestões de usuário, normalização, força da senha, idade.
- **De propriedade no servidor:** nenhum usuário inválido ou reservado é criado, nenhum menor de 13 é aceito e nenhum token de e-mail é usado duas vezes.
- **Limites e o desafio:** cobertos por testes próprios.
- **E-mail:** um provedor falso nos testes confere o conteúdo e os links.
- **Ponta a ponta:** do cadastro até a confirmação, nos dois temas e em 390 px.

## Ordem
1. **A** — Tela nova e servidor:
   - campos, regras, disponibilidade ao vivo, data de nascimento, termos e proteção contra robôs;
   - e-mail guardado, mas ainda sem envio.
2. **B** — E-mail de verdade:
   - confirmar a conta;
   - "esqueci a senha";
   - aviso de login novo;
   - trocar o e-mail;
   - nível de verificação do servidor.

A fase A não depende do provedor. A fase B depende.

## Decisões
- **Data de nascimento:** entra (antes ficou "sem idade por agora"; a paridade pede).
- **Códigos de recuperação:** ficam opcionais, como foi escolhido.
- **Provedor de e-mail:** pendente (precisa do domínio `muriloferreira.dev` com registros SPF/DKIM no DNS).

## Fora deste plano
- **Telefone e SMS:** custo por mensagem.
- **Entrar com Google/Apple ou por QR code:** QR fica para quando houver app no celular.
