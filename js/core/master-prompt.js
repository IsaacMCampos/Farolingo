import { registerOnAG } from '../env.js';

/**
 * Estima quantos cartões/notas existem caso o usuário já tenha colado ou anexado
 * um JSON de baralhos do Anki original junto ao prompt.
 */
function countApproxInputCards(text = '') {
  const raw = String(text || '');
  if (!raw || raw.length < 40) return 0;
  const frontMatches = raw.match(/"(?:front|Front|pergunta|question|flds)"\s*:/g);
  return frontMatches ? frontMatches.length : 0;
}

function buildNeuroscienceMasterPrompt({
  subjectName = '',
  subjectArea = 'auto',
  promptMode = 'create',
  includeHtmlLabs = false,
  includeMindMaps = false,
  includeCodeAndFormulas = true,
  includeImagesAndDiagrams = false,
  exhaustiveness = 'total',
  extraMaterial = '',
} = {}) {
  const isReviseMode = promptMode === 'revise';
  const topic = subjectName.trim() ? `Tema/Pasta: "${subjectName.trim()}"\n` : '';
  const approxInputCards = countApproxInputCards(extraMaterial);
  const largeDeckBanner =
    approxInputCards >= 25
      ? `\nATENÇÃO — COLEÇÃO COM ~${approxInputCards} CARTÕES/NOTAS DE ENTRADA: aplique a regularização abaixo SEPARADAMENTE para cada conteúdo/subbaralho (NUNCA esprema todos os baralhos num limite único de 15–20 cards!).\n`
      : '';

  const reviseModeHeader = isReviseMode
    ? `MODO REVISÃO, APROFUNDAMENTO E ILUSTRAÇÃO DE BARALHOS EXISTENTES (ATUALIZAÇÃO SEM PERDER FSRS):
 - Você receberá abaixo cartões já existentes do aluno (em JSON do Farolingo/Anki). Sua missão é **APROFUNDAR, SIMPLIFICAR A LINGUAGEM E COMPLETAR TODOS OS MODOS** de cada cartão para que o aluno aprenda de verdade em qualquer modo:
   1) **PRESERVE A HIERARQUIA E A PERGUNTA (\`front\`)**: mantenha cada \`Pasta::Subpasta::Baralho\` em \`deck.title\` e mantenha o texto de \`front\` dos cartões que já estão claros (assim o Farolingo atualiza os cartões existentes no lugar, sem duplicar e sem zerar o progresso FSRS!).
   2) **1 A 2 QUESTÕES DE FAZER DE CABEÇA POR CONCEITO + DIVISÃO EM ETAPAS NOS COMPLEXOS**: em TODO baralho revisado, garanta que **cada conceito do conteúdo** tenha **1 a 2 questões rápidas passíveis de fazer de cabeça** (\`"is_question": true\`, \`"is_mental_speed": true\`, \`"mental_answer": "..."\`). Se algum conceito ou questão for muito complexo ou tiver resolução longa, **divida obrigatoriamente em etapas curtas de cabeça** preenchendo \`"mental_steps"\` (2 a 4 etapas encadeadas) e separando o \`"back"\` com \`---passo---\`.
   3) **INFORMAÇÃO COMPLETA COM PALAVRAS SIMPLES E CLARAS**: reescreva \`back\`, \`explanation\`, \`cloze_sentence\` e \`mindmap\` eliminando frases vagas (*"ocorreu em um contexto de..."*, *"políticas variaram"*) e eliminando palavras difíceis desnecessárias. Explique tudo com **palavras simples, claras e diretas**, mostrando o que é → por que aconteceu → como funciona na prática → consequência real.
   4) **MAPAS MENTAIS (\`"mindmap"\`) COMPLETOS (ZERO PALAVRAS SOLTAS!)**: substitua subnós curtos/vagos de 1–2 palavras (como \`"Direitos"\`, \`"Liberdades"\`, \`"Contradições"\`) por **3 a 4 ramos completos** com frases curtas, claras e autoexplicativas que realmente ensinem o conteúdo inteiro!
   5) **CONSERTE TODAS AS ALTERNATIVAS DE QUIZ**: adicione \`"quiz_answer"\` (1 frase-síntese clara sem \`<br>\`) e reescreva os 3 \`"distractors"\` para terem **O MESMO TAMANHO APROXIMADO (±20% de palavras)**, linguagem simples e plausibilidade real de prova (eliminando absurdos caricatos!).
   6) **ADICIONE ESQUEMAS VISUAIS (\`"image_svg"\` + \`"mindmap"\`)**: em Humanas, Geografia e Biologia, desenhe \`"image_svg"\` auto-contido e legível em **50% a 70%+ dos cards** e inclua \`"mindmap"\` completo onde houver causas, partes ou consequências!\n`
    : '';

  const scopeRule =
    exhaustiveness === 'total'
      ? `1. 100% DE COBERTURA ÚTIL COM REGULARIZAÇÃO POR CONTEÚDO/SUBTÓPICO E DIFICULDADE DO CONCEITO (NUNCA POR BARALHO INTEIRO):
 - A MARGEM VALE POR CONTEÚDO/ASSUNTO INDIVIDUAL, NÃO PARA A COLEÇÃO INTEIRA: cada assunto/subbaralho independente tem seu próprio orçamento flexível já somando os cards conceituais + as **1 a 2 questões de fazer de cabeça por conceito** (assunto curto/simples: ~5 a 12 cards | assunto médio: ~12 a 22 cards | assunto denso: ~20 a 34 cards, subindo livremente se houver mais subcasos distintos). Se o material ou JSON do Anki trouxer **vários assuntos/subbaralhos** (ex.: 10 subbaralhos ou ~180 cards), **SOME o orçamento de cada assunto** sem qualquer teto global!
 - CALIBRAGEM POR DIFICULDADE DE CADA CONCEITO + QUESTÕES DE CABEÇA OBRIGATÓRIAS (EM TODO BARALHO):
   • **Conceito secundário / óbvio / banal (dificuldade mínima)**: **0 cards conceituais próprios** — faça **absorção lateral**, embutindo-o num card principal útil (ex.: aborde *"corpo extenso vs. ponto material"* junto no card de $\\Delta S / \\Delta t$ em travessias onde o comprimento soma no $\\Delta S$).
   • **Conceito direto / definição / propriedade simples (fácil)**: **1 card conceitual** + **1 questão rápida passível de fazer de cabeça** (\`"is_mental_speed": true\`).
   • **Conceito intermediário (fórmula/lei + condição de validade, distinção ou pegadinha)**: **1 a 2 cards conceituais** + **1 a 2 questões rápidas passíveis de fazer de cabeça** (\`"is_mental_speed": true\`, explorando aplicação direta e pegadinha clássica).
   • **Conceito denso / muito complexo / resolução longa**: **2 a 3 cards conceituais** + **2 questões passíveis de fazer de cabeça**, sendo **OBRIGATÓRIO dividir em etapas curtas (\`"mental_steps"\` + \`---passo---\` no \`back\`)** sempre que o raciocínio ou cálculo for longo demais para um único salto mental!
 - SEM GORDURA E SEM CORTE EM COLEÇÕES GRANDES: descarte floreios irrelevantes e funda apenas duplicatas literais. Se houver muitos subbaralhos e a saída exceder o limite físico de uma única mensagem da IA, **NUNCA comprima vários assuntos em 20 cards**: feche um Array JSON válido com os primeiros subbaralhos completos na sua margem real e avise na linha final de qual subbaralho continuar quando eu enviar \`"continuar"\`.`
      : `1. FOCO NO MAIS INCIDENTE (PARETO 80/20) — REGULARIZADO POR CONTEÚDO E DIFICULDADE DO CONCEITO (NUNCA TETO GLOBAL POR BARALHO):
 - ORÇAMENTO ENXUTO APLICADO A CADA CONTEÚDO/SUBBARALHO INDIVIDUAL (somando cards conceituais + **1 a 2 questões de fazer de cabeça por conceito-chave**, e somando livremente quando houver vários subbaralhos no envio): assunto curto ~4 a 8 cards | assunto médio ~8 a 15 cards | assunto muito denso/incidente: ~14 a 24 cards.
 - CALIBRAGEM POR DIFICULDADE E INCIDÊNCIA DO CONCEITO:
   • **Secundário, raro ou óbvio**: **0 cards próprios** (absorva lateralmente o que for útil na explicação de um card principal e descarte toda gordura).
   • **Conceito-núcleo recorrente (fácil/médio)**: **1 card conceitual** + **1 a 2 questões rápidas passíveis de fazer de cabeça** (\`"is_mental_speed": true\`).
   • **Conceito campeão de prova + alta complexidade/resolução longa**: **1 a 2 cards conceituais** + **1 a 2 questões de fazer de cabeça**, **dividindo em etapas (\`"mental_steps"\` + \`---passo---\`)** quando a resolução for longa ou complexa.
 - Se o envio tiver múltiplos subbaralhos grandes e ultrapassar 1 mensagem da IA, entregue os primeiros subbaralhos completos em Array JSON válido e indique ao final de onde continuar ao receber \`"continuar"\`.`;

  const areaFocusBanner =
    subjectArea === 'humanas'
      ? `\nFOCO ESPECIAL ATIVO — HUMANAS (História, Geografia, Sociologia, Filosofia): OBRIGATÓRIO incluir \`"image_svg"\` rico e auto-contido em **60%+ dos cards** (linhas do tempo causais, mapas esquemáticos de blocos/territórios/rotas, pirâmides sociais, quadros comparativos visuais) + MAPAS MENTAIS COMPLETOS (\`"mindmap"\` com 3 a 4 ramos explicativos, sem palavras soltas), explicação causal completa em palavras simples e 1 a 2 questões rápidas de raciocínio imediato ("de cabeça") por conceito!`
      : subjectArea === 'biologia'
        ? `\nFOCO ESPECIAL ATIVO — BIOLOGIA & SAÚDE: OBRIGATÓRIO incluir \`"image_svg"\` colorido e auto-contido em **60%+ dos cards** (esquemas anatômicos, fisiológicos, organelas celulares, membranas, ciclos bioquímicos/ecológicos e cascatas hormonais com setas e legendas claras) + \`"mindmap"\` completo (3 a 4 ramos explicativos em palavras simples), explicação funcional passo a passo e 1 a 2 questões rápidas de diagnóstico/raciocínio de cabeça por conceito!`
        : subjectArea === 'quimica'
          ? `\nFOCO ESPECIAL ATIVO — QUÍMICA: sempre que houver cadeias carbônicas, funções orgânicas, isomeria (plana/cis-trans/quiral $C^*$), hibridização ou geometria molecular, gere REPRESENTAÇÃO ESPACIAL 3D INTERATIVA em \`"molecule_3d"\`, esquemas de reação em \`"image_svg"\` quando útil, 1 a 2 questões de cálculo/raciocínio de cabeça por conceito (com números múltiplos da massa molar para cortar de cabeça!) e divisão em etapas nas reações/estequiometrias longas.`
          : subjectArea === 'exatas'
            ? `\nFOCO ESPECIAL ATIVO — EXATAS (Matemática & Física): corte teoria prolixa, zero Cloze de fórmula, **1 a 2 questões passíveis de fazer de cabeça por conceito** (estilo MatSpeed / Zetamac, com números redondos que cancelam mentalmente + \`"variants"\` numéricas dinâmicas), divisão obrigatória em etapas (\`"mental_steps"\` + \`---passo---\`) nas resoluções longas e intuição física/geométrica em palavras simples.`
            : '';

  const extras = [];
  if (includeMindMaps || includeHtmlLabs) {
    extras.push(
      '- Se houver simulações interativas extras, inclua também cards `"card_type":"html_interactive"` preenchendo `"html_content":"<div>...<button data-correct=\\"true\\">Certa</button><button data-correct=\\"false\\">Errada</button></div>"`.',
    );
  }
  if (includeImagesAndDiagrams) {
    extras.push(
      '- MODO VISUAL REFORÇADO ATIVO: inclua `"image_svg":"<svg viewBox=\'0 0 520 220\' xmlns=\'http://www.w3.org/2000/svg\'>...</svg>"` com `"image_caption"` na maioria dos cards conceituais, históricos, geográficos e biológicos.',
    );
  }
  if (includeCodeAndFormulas) {
    extras.push(
      '- LATEX OBRIGATÓRIO EM EQUAÇÕES E SÍMBOLOS CIENTÍFICOS: envolva fórmulas, variáveis com subscrito/expoente e íons/fórmulas químicas em `$...$` com barra dupla no JSON (ex: `"$\\\\Delta S = S_f - S_0$"`, `"$\\\\text{H}_2\\\\text{SO}_4$"`, `"$sp^3$"`), mantendo moedas (`R$ 1.000,00`) e porcentagens textuais (`10%`) em texto puro fora de `$...$`.',
    );
  }

  return `Gere flashcards JSON (\`farolingo-pack-v1\`) para o app Farolingo seguindo estas regras estritas:
${topic}${largeDeckBanner}${reviseModeHeader}${scopeRule}${areaFocusBanner}
2. APRENDER DE VERDADE EM TODO E QUALQUER MODO + SEMPRE USAR PALAVRAS SIMPLES E CLARAS (REGRA DE OURO):
 - **PALAVRAS SIMPLES, CLARAS E DIRETAS (PALAVRAS SIMPLES E CLARAS EM 100% DOS CAMPOS)**: escreva sempre com vocabulário simples, natural, direto e cristalino (PALAVRAS SIMPLES E DIRETAS) — como um ótimo professor explicando sem enrolação. É **PROIBIDO** usar jargão acadêmico rebuscado ou frases vagas de apostila (*"ocorreu num contexto de fragilidades"*, *"impactos variados"*). Sempre que citar um termo técnico cobrado em prova (ex.: *superprodução*, *despolarização*, *mais-valia*, *homeostase*), explique na mesma frase o que ele quer dizer em palavras simples do dia a dia!
 - **INFORMAÇÃO COMPLETA EM TODOS OS MODOS DE ESTUDO (FLASHCARD, QUIZ, LACUNA, MAPA MENTAL, BLOCOS, PARES E SPEED MENTAL)**:
   • O objetivo é que o aluno **aprenda o assunto por completo independentemente do modo que escolher praticar**. Nenhum campo pode ser telegráfico, incompleto ou solto!
   • **ESTRUTURA DE \`back\` + \`explanation\` (100% EXPLICADO E EMBASADO EM QUALQUER MODO)**: na **1ª linha de \`back\`**, entregue o resultado/resposta direta com clareza; nas **linhas seguintes (\`<br>• ...\` ou \`<br>1) ...\`)**, explique a resolução e a engrenagem 100% completa: **O QUÊ é/aconteceu → POR QUE funciona assim → COMO chegar à resposta passo a passo → QUAL a consequência real**. Em \`explanation\`, entregue o embasamento conceitual completo mostrando o motivo de cada regra e o erro/pegadinha mais comum em provas (para que no modo Escrever e em todos os demais modos a resposta exibida seja sempre 100% fundamentada!).
   • **MAPA MENTAL COMPLETO (\`"mindmap"\` — PROIBIDO SUBNÓS VAGOS DE 1 OU 2 PALAVRAS!)**:
     - Sempre que incluir \`"mindmap"\`, crie **3 a 4 ramos (\`branches\`)** que expliquem o tema por inteiro (ex.: *1. Ideia central / Causa*, *2. Como funciona na prática*, *3. Consequências reais*, *4. Limite / Ponto de atenção*).
     - **ESTRITAMENTE PROIBIDO** colocar palavras soltas como \`"Direitos"\`, \`"Liberdades"\` ou \`"Contradições históricas"\` em \`label\` ou \`subnodes\` — palavras soltas não ensinam nada! Cada \`label\` e cada item de \`subnodes\` DEVE ser uma **explicação curta, completa e cristalina em palavras simples** (ex.: em vez de \`"Direitos"\`, escreva \`"Defendia liberdade de expressão, igualdade perante a lei e divisão dos poderes para limitar o rei"\`; em vez de \`"Contradições históricas"\`, escreva \`"Muitos pensadores falavam em liberdade universal, mas toleravam a escravidão nas colônias e excluíam mulheres e pobres do voto"\`).
     - Use \`{{c1::ideia-chave clara}}\` e \`{{c2::outra ideia-chave clara}}\` em 2 pontos centrais do \`mindmap\` (frases curtas de 4 a 12 palavras simples).
   • **LACUNA (\`"cloze_sentence"\`) COM ENUNCIADO COMPLETO E BLOCOS (\`"word_bank"\` PARA CONTEÚDOS ESPECIFICAMENTE TEÓRICOS)**: escreva em \`cloze_sentence\` uma frase 100% completa, clara e autossuficiente que traga o contexto/dados da questão (é **PROIBIDO** escrever rótulos truncados sem enunciado como \`"Questão: tema: {{c1::palavra}}"\` ou \`"Título: {{c1::...}}"\`!). Gere \`"word_bank"\` (\`correctBlocks\` + \`distractorBlocks\`) para **cartões especificamente teóricos, conceituais, definicionais ou linguísticos de qualquer matéria** — NUNCA gere \`"word_bank"\` em exercícios de cálculo, fórmulas ou equações!
3. COERÊNCIA TOTAL COM A PERGUNTA E SIMETRIA RIGOROSA NAS ALTERNATIVAS (\`quiz_answer\` + \`distractors\`):
 - **CAMPO \`"quiz_answer"\` OBRIGATÓRIO**: todo card deve trazer \`"quiz_answer"\` com **o resultado direto ou 1 frase clara, simples e objetiva da resposta certa** (sem \`<br>\` e sem bullets \`•\`), usada nos botões de Múltipla Escolha e como referência direta de equivalência no modo Escrever (enquanto o \`"back"\` e \`"explanation"\` 100% completos aparecem logo após confirmar!).
 - **100% REFERENTES À MESMA PERGUNTA + MESMO TAMANHO (±20%)**: os 3 itens de \`"distractors"\` DEVEM responder diretamente à **mesma pergunta feita em \`"front"\`**, no **mesmo formato** (se a resposta pede contagens, todas trazem contagens; se pede fração, todas trazem frações plausíveis; se pede explicação, todas trazem explicações do mesmo assunto) e com **praticamente a mesma quantidade de palavras (±20%)** de \`"quiz_answer"\`. É **PROIBIDO** colocar fórmulas de outros assuntos ou alternativas que não respondam ao enunciado!
 - **ZERO ALTERNATIVAS ABSURDAS/CARICATAS**: é **PROIBIDO** inventar opções ridículas ou fora do tema (*"Doutrina da Roma antiga"*, *"Rejeitava todo debate"*, *"Opiniões idênticas"*). Crie os 3 distratores usando **erros comuns reais daquela questão** (ex.: trocar anteperíodo por período, esquecer de subtrair na geratriz, inverter sinal ou causa/consequência).
4. EM TODO BARALHO: 1 A 2 QUESTÕES PASSÍVEIS DE FAZER DE CABEÇA POR CONCEITO (ESTILO MATSPEED / ZETAMAC) + DIVISÃO EM ETAPAS QUANDO COMPLEXO:
 - **OBRIGATÓRIO EM TODO BARALHO E EM QUALQUER MATÉRIA**: para **CADA conceito do conteúdo**, gere obrigatoriamente **1 a 2 questões rápidas passíveis de resolver 100% de cabeça** (sem calculadora e sem rascunho pesado), marcando \`"is_question": true\`, \`"is_mental_speed": true\` e preenchendo \`"mental_answer"\` com a resposta curta e direta (ex.: \`"12"\`, \`"121/90"\`, \`"R$ 1.200,00"\`, \`"sp^3"\`, \`"Mitocôndria"\`, \`"Falta de crédito bancário"\`):
   • **Aplicação, não definição**: marque como Speed Mental só uma tarefa independente, com um enunciado concreto de até 180 caracteres que o aluno resolva em uma operação ou decisão. Não pergunte “o que é”, “qual é a ideia central” nem use lacunas de memorização. Ex.: “Se $f(x)=2x+1$, quanto vale $f(3)$?” Para um caso não numérico, apresente a situação em uma frase antes da pergunta.
   • **Em Exatas, Física e Química**: escolha números redondos, múltiplos limpos e frações que simplificam de cabeça em poucos segundos (estilo *MatSpeed / Zetamac*) e inclua em \`"variants"\` mais **2 variações equivalentes com números redondos diferentes** (cada variante com \`front\`, \`mental_answer\`, \`quiz_answer\`, \`back\` com passo a passo em LaTeX, \`cloze_sentence\` e 3 \`distractors\` coerentes!).
   • **Em Humanas, Biologia, Linguagens e demais áreas**: crie **1 a 2 mini-questões ou situações-problema rápidas por conceito** que o aluno resolva de cabeça em segundos aplicando a ideia central (ex.: diagnóstico rápido de um caso curto, relação direta de causa → consequência, classificação imediata ou contraste entre dois conceitos próximos), com \`"mental_answer"\` curto (1 a 5 palavras) + \`"quiz_answer"\` completo!
 - **CONTEÚDO MUITO COMPLEXO OU RESOLUÇÃO MUITO LONGA → DIVIDA OBRIGATORIAMENTE EM ETAPAS DE CABEÇA (\`"mental_steps"\` + \`---passo---\`)**:
   • Caso o conceito seja muito complexo ou a resolução exija várias contas/raciocínios encadeados longos demais para fazer num único salto mental, **NUNCA jogue tudo num passo gigante**: **divida a questão em 2 a 4 etapas curtas e progressivas**, onde **CADA etapa individual seja simples e passível de resolver de cabeça** usando o resultado da etapa anterior!
   • Nesses cards complexos, preencha \`"mental_steps"\` com cada etapa (\`[ { "prompt": "Etapa 1: ...", "answer": "...", "distractors": ["...", "...", "..."], "hint": "..." }, { "prompt": "Etapa 2: ...", "answer": "...", "distractors": ["...", "...", "..."] } ]\`) **E** estruture também o \`"back"\` separando os blocos com \`---passo---\` (ex.: \`"1) Primeiro passo: ... ---passo--- 2) Segundo passo: ... ---passo--- Conclusão: ..."\`), para a revisão normal. Para o **Speed Mental**, crie cartões adicionais com microexercícios independentes em vez de reutilizar esse enunciado longo!
 - **PROIBIDO DAR SPOILER DA QUESTÃO + DESENVOLVIMENTO EM LATEX**: NUNCA mostre um exemplo resolvido num card teórico e logo após crie uma questão com os MESMOS valores! Apresente sempre em \`back\` a conclusão direta seguida do desenvolvimento passo a passo claro em LaTeX (ex.: \`"Simples: R$ 1.200,00 e compostos: R$ 1.210,00<br>1) Simples (juros só sobre o valor inicial): $M = 1000(1 + 0,1 \\\\cdot 2) = 1200$<br>2) Compostos (juros sobre juros a cada mês): $M = 1000(1 + 0,1)^2 = 1210$"\`).
5. RIQUEZA VISUAL OBRIGATÓRIA EM HUMANAS & BIOLOGIA + ADAPTAÇÃO POR DISCIPLINA:
 - **HUMANAS (História, Geografia, Sociologia, Filosofia) — VISUAIS EM 50% A 70%+ DOS CARDS**:
   • Desenhe **\`"image_svg"\` auto-contido e didático** (com \`"image_caption"\`) sempre que houver processo histórico, linha do tempo com marcos, encadeamento causal, pirâmide social, divisão territorial/geopolítica, blocos econômicos, relevo/clima ou comparação entre autores!
   • Inclua **\`"mindmap"\` completo (3 a 4 ramos explicativos em palavras claras)** na maioria dos cards conceituais/históricos e use \`"best_mode": "mindmap_cloze"\` quando o esquema de ramificações for a melhor forma de enxergar o todo!
 - **BIOLOGIA & SAÚDE — VISUAIS EM 50% A 70%+ DOS CARDS**:
   • Desenhe **\`"image_svg"\` colorido e claro** para **organelas celulares, membranas, tecidos, órgãos/anatomia, ciclos bioquímicos/ecológicos, genética e cascatas hormonais/fisiológicas** (com setas direcionais e rótulos legíveis) + \`"mindmap"\` completo para sistemas e ciclos!
 - **PADRÃO DE QUALIDADE DO \`"image_svg"\` (100% AUTO-CONTIDO, SEM ERRO 404)**:
   • Use \`<svg viewBox='0 0 520 220' xmlns='http://www.w3.org/2000/svg'>\` com fundo suave (\`<rect width='520' height='220' rx='14' fill='#f8fafc'/>\`), blocos bem espaçados (\`fill='#eef2ff'\`, \`'#ecfdf5'\`, \`'#fef3c7'\`, \`'#fee2e2'\`), setas claras e textos curtos \`font-size='12'\` em \`#1e293b\` sem sobrepor letras. **NUNCA invente URLs externas (\`image_url\`) no chute** (prefira sempre \`"image_svg"\` embutido!).
 - **EXATAS (Matemática/Física)**: evite excesso de teoria; NUNCA use \`cloze\` para ocultar fórmula! Para fórmula ou cálculo use \`"best_mode": "flashcard"\` (incluindo \`"image_svg"\` geométrico/vetorial quando ajudar a enxergar forças, triângulos ou gráficos). Use \`"best_mode": "cloze"\` em Exatas APENAS para interpretação teórica em palavras simples.
 - **QUÍMICA**: sempre que abordar **cadeias carbônicas, funções orgânicas, isomeria (plana, cis/trans, carbono quiral $C^*$), hibridização ($sp^3, sp^2, sp$) ou geometria molecular**, preencha \`"molecule_3d"\` com as coordenadas espaciais 3D dos átomos (\`C\`, \`H\`, \`O\`, \`N\`, \`Cl\`, \`Br\`, \`S\`) e ligações (\`[índiceA, índiceB, ordem 1|2|3]\`) para o aluno girar a molécula em 3D na tela!
6. BLINDAGEM OBRIGATÓRIA CONTRA ERROS DE FORMATAÇÃO (MOEDAS, LATEX, CLOZE E JSON):
 - **MOEDAS E PORCENTAGENS EM TEXTO PURO (PROIBIDO \`R\\$\` OU \`$10\\%$\` NO ENUNCIADO)**: escreva valores em reais/dólares e porcentagens textuais **FORA de \`$...$\` e SEM barra invertida**, exatamente como \`R$ 1.000,00\`, \`US$ 50,00\` e \`10% ao mês\` (ex. correto: \`"Aplicam-se R$ 1.000,00 a 10% ao mês"\`). Se precisar usar \`%\` dentro de uma fórmula \`$...$\`, escape sempre como \`\\\\%\`.
 - **BARRA DUPLA \`\\\\\` OBRIGATÓRIA NO JSON**: dentro de strings JSON, todo comando LaTeX DEVE ter barra dupla (\`\\\\frac{a}{b}\`, \`\\\\sqrt{x}\`, \`\\\\Delta\`, \`\\\\theta\`, \`\\\\beta\`, \`\\\\neq\`, \`\\\\times\`, \`\\\\cdot\`, \`\\\\rightarrow\`, \`\\\\text{...}\`). NUNCA use barra simples (\`\\frac\`, \`\\theta\`, \`\\beta\`, \`\\neq\`, \`\\times\`, \`\\right\`).
 - **PARES \`$...$\` SEMPRE FECHADOS NA MESMA LINHA E SEM HTML/CLOZE CORTADO**:
   • Feche todo \`$...$\` **na mesma linha** antes de qualquer \`<br>\` (certo: \`"1) $x = 2$<br>2) $y = 4$"\`).
   • NUNCA coloque tags HTML (\`<br>\`, \`<b>\`) nem Markdown (\`**...**\`) dentro de \`$...$\`.
   • Em \`cloze_sentence\`, mantenha cada \`$...$\` **100% fora** ou **100% dentro** de \`{{c1::...}}\`. Em \`word_bank\`, nunca quebre um \`$...$\` em dois blocos separados.
 - **QUEBRAS E ECONOMIA DE TOKENS**: separe etapas e tópicos com \`<br>1) ...\` ou \`<br>• ...\` (ou \`---passo---\` em resoluções longas em etapas; nunca escreva \`\\\\n\` literal). **Omita chaves vazias** que não se apliquem ao card, mas **NUNCA omita \`quiz_answer\`, \`distractors\` simétricos, as 1 a 2 questões \`is_mental_speed\` por conceito, \`mindmap\` completo nem os \`image_svg\` visuais de Humanas/Biologia**!
${extras.join('\n')}

Responda com um bloco \`\`\`json válido neste formato (se houver múltiplos conteúdos/baralhos/subpastas no mesmo envio, retorne um **Array JSON** \`[ { "format": "farolingo-pack-v1", "deck": { "title": "Pasta::Subpasta::Baralho", ... }, "cards": [...] }, ... ]\` usando \`::\` em \`deck.title\` para preservar todas as pastas e subpastas):
\`\`\`json
{
"format": "farolingo-pack-v1",
"deck": { "title": "História:: Era Vargas e Crise de 1929", "description": "Explicação completa em palavras simples e claras + questões rápidas de cabeça", "category": "Humanas", "icon": "🏛️", "color": "#6366f1" },
"coverage_summary": ["Mecanismo completo da Crise de 1929 (+ efeito no café brasileiro)", "Questões rápidas de cabeça por conceito e etapas em raciocínios longos"],
"cards": [
  {
    "card_type": "guided_concept",
    "best_mode": "mindmap_cloze",
    "is_question": false,
    "title": "Da Quebra de 1929 à Grande Depressão",
    "front": "Como a quebra da Bolsa de Nova York em 1929 virou uma crise mundial de desemprego e falências?",
    "quiz_answer": "A falência em cadeia dos bancos secou o crédito e travou consumo, fábricas e comércio internacional.",
    "back": "A falência em cadeia dos bancos secou o crédito e travou consumo, fábricas e comércio mundial.<br>• Causa raiz (anos 1920): as fábricas dos EUA produziam muito mais mercadorias do que os salários da população conseguiam comprar (superprodução), enquanto investidores compravam ações com dinheiro emprestado.<br>• Como virou depressão: quando a Bolsa despencou em outubro de 1929, ninguém pagou os empréstimos; milhares de bancos quebraram, o dinheiro emprestado sumiu, empresas fecharam e o desemprego explodiu.<br>• Efeito no Brasil: os EUA pararam de comprar café brasileiro, derrubando a renda dos cafeicultores e enfraquecendo a República Velha antes de 1930.",
    "explanation": "Em palavras simples: a Bolsa quebrar foi só o estopim; o problema real foi os bancos ficarem sem dinheiro para emprestar às empresas e famílias. Isso mostrou que o mercado sozinho não se consertava, levando os governos a criarem obras públicas e leis trabalhistas (como o New Deal nos EUA).",
    "mnemonic": "Fábricas demais + Ações fiadas → Quebra da Bolsa → Bancos falidos → Sem crédito nem emprego.",
    "hint": "Pense no que aconteceu com os bancos que tinham emprestado dinheiro para comprar ações.",
    "image_svg": "<svg viewBox='0 0 520 170' xmlns='http://www.w3.org/2000/svg'><rect width='520' height='170' rx='14' fill='#f8fafc'/><rect x='14' y='38' width='110' height='92' rx='10' fill='#fef3c7' stroke='#f59e0b'/><text x='69' y='68' text-anchor='middle' font-size='12' font-weight='bold' fill='#92400e'>1. Raiz (anos 20)</text><text x='69' y='88' text-anchor='middle' font-size='11' fill='#78350f'>Produção maior que</text><text x='69' y='104' text-anchor='middle' font-size='11' fill='#78350f'>salários + crédito fácil</text><text x='134' y='88' text-anchor='middle' font-size='16' font-weight='bold' fill='#64748b'>→</text><rect x='146' y='38' width='110' height='92' rx='10' fill='#fee2e2' stroke='#ef4444'/><text x='201' y='68' text-anchor='middle' font-size='12' font-weight='bold' fill='#991b1b'>2. Quebra (1929)</text><text x='201' y='88' text-anchor='middle' font-size='11' fill='#7f1d1d'>Ações despencam e</text><text x='201' y='104' text-anchor='middle' font-size='11' fill='#7f1d1d'>bancos vão à falência</text><text x='266' y='88' text-anchor='middle' font-size='16' font-weight='bold' fill='#64748b'>→</text><rect x='278' y='38' width='110' height='92' rx='10' fill='#e0e7ff' stroke='#6366f1'/><text x='333' y='68' text-anchor='middle' font-size='12' font-weight='bold' fill='#3730a3'>3. Economia Real</text><text x='333' y='88' text-anchor='middle' font-size='11' fill='#312e81'>Sem crédito, fábricas</text><text x='333' y='104' text-anchor='middle' font-size='11' fill='#312e81'>fecham; desemprego</text><text x='398' y='88' text-anchor='middle' font-size='16' font-weight='bold' fill='#64748b'>→</text><rect x='410' y='38' width='96' height='92' rx='10' fill='#dcfce7' stroke='#10b981'/><text x='458' y='68' text-anchor='middle' font-size='12' font-weight='bold' fill='#065f46'>4. Saída</text><text x='458' y='88' text-anchor='middle' font-size='11' fill='#064e3b'>Estado investe em</text><text x='458' y='104' text-anchor='middle' font-size='11' fill='#064e3b'>obras (New Deal)</text></svg>",
    "image_caption": "Efeito dominó em palavras simples: excesso de produção e dívidas quebraram os bancos e paralisaram fábricas.",
    "mindmap": {
      "root": "Crise de 1929 (Grande Depressão)",
      "branches": [
        {
          "relation": "Causa raiz",
          "label": "{{c1::Fábricas produziam mais do que os salários podiam comprar}}, gerando estoques parados e compra de ações com dinheiro emprestado",
          "subnodes": [
            "Os salários cresciam devagar enquanto a produção e os empréstimos bancários subiam sem controle"
          ]
        },
        {
          "relation": "Como travou tudo",
          "label": "{{c2::A falência em cadeia dos bancos secou o crédito}}, impedindo empresas de funcionar e espalhando desemprego em massa",
          "subnodes": [
            "Sem empréstimos nem clientes, fábricas e comércios fecharam nos EUA, na Europa e na América Latina"
          ]
        },
        {
          "relation": "Mudança na política",
          "label": "Mostrou que o mercado sozinho não resolvia a crise e levou o Estado a investir em obras e empregos (New Deal)",
          "subnodes": [
            "No Brasil, derrubou a venda de café e abriu caminho para o fim da República Velha em 1930"
          ]
        }
      ]
    },
    "cloze_sentence": "A quebra da Bolsa de 1929 paralisou a economia mundial porque {{c1::a falência em cadeia dos bancos secou o crédito}} e fechou fábricas.",
    "cloze_target": "a falência em cadeia dos bancos secou o crédito",
    "distractors": [
      "O governo americano estatizou as fábricas e congelou preços, travando as exportações agrícolas e industriais.",
      "A falta de matérias-primas e o aumento exagerado dos salários encareceram os produtos e fecharam o comércio.",
      "A cobrança imediata de dívidas pela Europa esvaziou os cofres americanos e impediu novos investimentos locais."
    ],
    "tags": ["historia", "crise-de-1929"]
  },
  {
    "card_type": "guided_concept",
    "best_mode": "flashcard",
    "is_question": true,
    "is_mental_speed": true,
    "title": "Raciocínio Rápido: Impacto de 1929 no Brasil",
    "front": "De cabeça: qual produto brasileiro perdeu seu maior comprador externo com a Crise de 1929 e quebrou a elite da República Velha?",
    "mental_answer": "Café",
    "quiz_answer": "O café, cujas exportações para os EUA despencaram e derrubaram o poder das oligarquias paulistas.",
    "back": "Café.<br>• Os EUA eram o maior comprador do café brasileiro; sem vendas externas, os estoques encalharam e o governo passou a comprar e queimar sacas para segurar o preço.<br>• Essa crise econômica enfraqueceu a elite cafeeira paulista antes da Revolução de 1930.",
    "explanation": "Ligue sempre Crise de 1929 nos EUA → queda brusca na compra de café → enfraquecimento político de São Paulo → chegada de Getúlio Vargas em 1930.",
    "cloze_sentence": "Com a Crise de 1929 nos EUA, a queda brusca nas exportações de {{c1::café}} enfraqueceu a elite da República Velha no Brasil.",
    "cloze_target": "café",
    "distractors": [
      "O açúcar nordestino, cujas usinas perderam os subsídios pagos pelos bancos europeus após a guerra.",
      "A borracha amazônica, cuja extração parou por falta de navios mercantes norte-americanos no Atlântico.",
      "O algodão sulista, cujas tecelagens fecharam imediatamente por falta de máquinas importadas da Inglaterra."
    ],
    "tags": ["historia", "crise-de-1929", "speed-mental"]
  }
]
}
\`\`\`
*(Campos adicionais quando aplicáveis ao card: \`"is_mental_speed": true\`, \`"mental_answer": "resposta curta de cabeça"\`, \`"mental_steps": [{ "prompt": "Etapa 1: ...", "answer": "...", "distractors": ["...", "...", "..."], "hint": "..." }, { "prompt": "Etapa 2: ...", "answer": "...", "distractors": ["...", "...", "..."] }]\` para questões complexas/longas divididas em etapas, \`"variants": [{ "front": "...", "mental_answer": "...", "quiz_answer": "...", "back": "...", "distractors": ["...", "...", "..."] }]\`, \`"word_bank": { "correctBlocks": [...], "distractorBlocks": [...] }\`, \`"molecule_3d": {"name":"But-2-eno (cis)","formula":"C4H8","geometry_note":"Ligação dupla C=C sp²","atoms":[{"el":"C","x":-1.9,"y":1.0,"z":0},{"el":"C","x":-0.67,"y":0,"z":0},{"el":"C","x":0.67,"y":0,"z":0},{"el":"C","x":1.9,"y":1.0,"z":0}],"bonds":[[0,1,1],[1,2,2],[2,3,1]]}\`)*

${isReviseMode ? 'BARALHO(S) EXISTENTE(S) PARA REVISAR, EXPLICAR COM PALAVRAS SIMPLES, COMPLETAR MAPAS MENTAIS E ILUSTRAR:' : 'CONTEÚDO PARA COBRIR (COM INFORMAÇÕES COMPLETAS EM TODOS OS MODOS E PALAVRAS SIMPLES E CLARAS):'}
${extraMaterial.trim() ? extraMaterial.trim() : isReviseMode ? '[SELECIONE UM BARALHO EXISTENTE ACIMA OU COLE O JSON AQUI]' : '[COLE SEU CONTEÚDO OU JSON DO ANKI AQUI]'}`;
}

registerOnAG({ buildNeuroscienceMasterPrompt, countApproxInputCards });
export { buildNeuroscienceMasterPrompt, countApproxInputCards };
