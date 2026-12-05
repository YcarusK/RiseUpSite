"use strict";

/* ==========================================================================
   DASU · Aplicação
   --------------------------------------------------------------------------
   Organização do arquivo:
     1. CONFIGURAÇÃO DA API  ← ajuste aqui quando tiver a API real
     2. Adaptadores          ← mapeiam o JSON da API para o formato da interface
     3. Dados de demonstração (modo mock)
     4. Camada de API
     5. Utilitários e ícones
     6. Componentes e telas
     7. Estado, navegação e eventos
   ========================================================================== */


/* ==========================================================================
   1. CONFIGURAÇÃO DA API
   ========================================================================== */
const CONFIG = {
  // true  = usa dados de demonstração (não chama a API)
  // false = chama a API real definida abaixo
  USE_MOCK: true,

  API_BASE_URL: "https://sua-api.com/v1",

  ENDPOINTS: {
    login: "/auth/login",                             // POST { email, password }
    recover: "/auth/recover",                         // POST { email }
    metrics: "/dashboard/metrics",                    // GET
    documents: "/documents",                          // GET
    document: (id) => `/documents/${encodeURIComponent(id)}`,          // GET
    analyze: "/documents/analyze",                    // POST multipart: file, type, multiple
    validate: (id) => `/documents/${encodeURIComponent(id)}/validate`, // POST { dueDate }
    users: "/users",                                  // GET
    userStatus: (id) => `/users/${encodeURIComponent(id)}/status`,     // PATCH { active }
  },

  SESSION_KEY: "dasu-session",
  SESSION_MINUTES: 30,
};


/* ==========================================================================
   2. ADAPTADORES
   Cada função recebe o JSON da API e devolve o formato que a interface usa.
   Quando você tiver a resposta real da API, é só ajustar os nomes dos campos aqui.
   ========================================================================== */
const adapters = {
  user(raw) {
    const name = raw.name ?? raw.nome ?? "";
    const role = String(raw.role ?? raw.perfil ?? "user").toLowerCase();
    return {
      id: raw.id,
      name,
      email: raw.email ?? "",
      role: role === "admin" || role === "administrador" ? "admin" : "user",
      initials: raw.initials ?? getInitials(name),
    };
  },

  managedUser(raw) {
    const user = adapters.user(raw);
    return {
      ...user,
      active: raw.active ?? raw.ativo ?? raw.status === "active",
      lastAccess: raw.lastAccess ?? raw.ultimo_acesso ?? "—",
    };
  },

  metrics(raw) {
    return {
      total: raw.total ?? raw.analyzed ?? raw.analisados ?? 0,
      validated: raw.validated ?? raw.validados ?? 0,
      review: raw.review ?? raw.revisao ?? 0,
    };
  },

  document(raw) {
    return {
      id: raw.id,
      name: raw.name ?? raw.nome ?? raw.filename ?? "Documento",
      type: raw.type ?? raw.tipo ?? "—",
      date: formatDate(raw.date ?? raw.data ?? raw.created_at),
      status: normalizeStatus(raw.status),
    };
  },

  documentDetail(raw) {
    const base = adapters.document(raw);
    const due = raw.dueDate ?? raw.vencimento ?? null;
    return {
      ...base,
      fields: (raw.fields ?? raw.campos ?? []).map((f) => ({
        label: f.label ?? f.nome,
        value: f.value ?? f.valor,
      })),
      dueDate: due && {
        value: due.value ?? due.valor ?? "",
        options: (due.options ?? due.opcoes ?? []).map((o) => ({
          value: o.value ?? o.valor,
          source: o.source ?? o.origem,
        })),
      },
    };
  },
};

function normalizeStatus(value) {
  const v = String(value ?? "").toLowerCase();
  if (["validado", "validated", "valid", "approved", "ok"].includes(v)) return "Validado";
  if (["revisar", "review", "divergente", "divergence", "needs_review"].includes(v)) return "Revisar";
  return "Processando";
}


/* ==========================================================================
   3. DADOS DE DEMONSTRAÇÃO (somente quando USE_MOCK = true)
   ========================================================================== */
const MOCK = {
  accounts: {
    "admin@dasu.demo": {
      password: "Admin123",
      user: { id: 1, name: "Marina Silva", email: "admin@dasu.demo", role: "admin" },
    },
    "usuario@dasu.demo": {
      password: "Usuario123",
      user: { id: 2, name: "Lucas Costa", email: "usuario@dasu.demo", role: "user" },
    },
  },
  metrics: { total: 142, validated: 128, review: 14 },
  documents: [
    { id: 1, name: "fatura_setembro.pdf", type: "Fatura", date: "01/10/2026", status: "Validado" },
    { id: 2, name: "NF_00321.pdf", type: "Nota Fiscal", date: "01/10/2026", status: "Revisar" },
    { id: 3, name: "comprovante.pdf", type: "Comprovante", date: "30/09/2026", status: "Validado" },
    { id: 4, name: "fatura_agosto.pdf", type: "Fatura", date: "29/09/2026", status: "Processando" },
    { id: 5, name: "NF_00308.pdf", type: "Nota Fiscal", date: "27/09/2026", status: "Revisar" },
    { id: 6, name: "recibo_servicos.jpg", type: "Comprovante", date: "25/09/2026", status: "Validado" },
  ],
  users: [
    { id: 1, name: "Marina Silva", email: "admin@dasu.demo", role: "admin", active: true, lastAccess: "Agora" },
    { id: 2, name: "Lucas Costa", email: "usuario@dasu.demo", role: "user", active: true, lastAccess: "Hoje, 09:42" },
    { id: 3, name: "Ana Martins", email: "ana@empresa.demo", role: "user", active: false, lastAccess: "28/09/2026" },
  ],
};

function mockDetail(doc) {
  const divergent = doc.status === "Revisar";
  return {
    ...doc,
    fields: [
      { label: "Número do documento", value: "NF-00321" },
      { label: "Data de emissão", value: "01/10/2026" },
      { label: "Emitente", value: "Almeida Serviços Ltda." },
      { label: "CNPJ", value: "28.584.728/0001-06" },
    ],
    dueDate: {
      value: "10/10/2026",
      options: divergent
        ? [
            { value: "10/10/2026", source: "Documento enviado" },
            { value: "12/10/2026", source: "Cadastro existente" },
          ]
        : [],
    },
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


/* ==========================================================================
   4. CAMADA DE API
   ========================================================================== */
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = "GET", body, formData } = {}) {
  const headers = { Accept: "application/json" };
  const token = state.session?.token;
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(CONFIG.API_BASE_URL + path, { method, headers, body: payload });
  } catch {
    throw new ApiError("Não foi possível conectar ao servidor. Verifique sua conexão.", 0);
  }

  if (response.status === 401 && state.session) {
    expireSession("Sua sessão expirou. Entre novamente para continuar.");
    throw new ApiError("Sessão expirada.", 401);
  }
  if (!response.ok) {
    let message = `Erro ${response.status} ao comunicar com o servidor.`;
    try {
      const data = await response.json();
      message = data.message ?? data.error ?? data.mensagem ?? message;
    } catch { /* corpo sem JSON */ }
    throw new ApiError(message, response.status);
  }
  return response.status === 204 ? null : response.json();
}

const api = {
  async login(email, password) {
    if (CONFIG.USE_MOCK) {
      await wait(650);
      const account = MOCK.accounts[email.toLowerCase()];
      if (!account || account.password !== password) {
        throw new ApiError("E-mail ou senha inválidos. Confira os dados da conta demonstrativa.", 401);
      }
      return { token: "mock-token", user: adapters.user(account.user) };
    }
    const data = await request(CONFIG.ENDPOINTS.login, { method: "POST", body: { email, password } });
    return { token: data.token ?? data.access_token, user: adapters.user(data.user ?? data) };
  },

  async recoverPassword(email) {
    if (CONFIG.USE_MOCK) { await wait(400); return; }
    await request(CONFIG.ENDPOINTS.recover, { method: "POST", body: { email } });
  },

  async getMetrics() {
    if (CONFIG.USE_MOCK) { await wait(300); return adapters.metrics(MOCK.metrics); }
    return adapters.metrics(await request(CONFIG.ENDPOINTS.metrics));
  },

  async getDocuments() {
    if (CONFIG.USE_MOCK) { await wait(300); return MOCK.documents.map(adapters.document); }
    const data = await request(CONFIG.ENDPOINTS.documents);
    return (Array.isArray(data) ? data : data.items ?? data.data ?? []).map(adapters.document);
  },

  async getDocument(id) {
    if (CONFIG.USE_MOCK) {
      await wait(300);
      const doc = MOCK.documents.find((d) => String(d.id) === String(id));
      if (!doc) throw new ApiError("Documento não encontrado.", 404);
      return adapters.documentDetail(mockDetail(doc));
    }
    return adapters.documentDetail(await request(CONFIG.ENDPOINTS.document(id)));
  },

  async analyzeDocument({ file, type, multiple }) {
    if (CONFIG.USE_MOCK) {
      await wait(4200);
      const doc = {
        id: Date.now(),
        name: file.name,
        type,
        date: new Intl.DateTimeFormat("pt-BR").format(new Date()),
        status: "Validado",
      };
      MOCK.documents.unshift(doc);
      return adapters.documentDetail(mockDetail(doc));
    }
    const formData = new FormData();
    formData.append("file", file);
    formData.append("type", type);
    formData.append("multiple", String(multiple));
    return adapters.documentDetail(await request(CONFIG.ENDPOINTS.analyze, { method: "POST", formData }));
  },

  async validateDocument(id, dueDate) {
    if (CONFIG.USE_MOCK) {
      await wait(400);
      const doc = MOCK.documents.find((d) => String(d.id) === String(id));
      if (doc) doc.status = "Validado";
      return;
    }
    await request(CONFIG.ENDPOINTS.validate(id), { method: "POST", body: { dueDate } });
  },

  async getUsers() {
    if (CONFIG.USE_MOCK) { await wait(300); return MOCK.users.map(adapters.managedUser); }
    const data = await request(CONFIG.ENDPOINTS.users);
    return (Array.isArray(data) ? data : data.items ?? data.data ?? []).map(adapters.managedUser);
  },

  async setUserActive(id, active) {
    if (CONFIG.USE_MOCK) {
      await wait(250);
      const user = MOCK.users.find((u) => u.id === id);
      if (user) user.active = active;
      return;
    }
    await request(CONFIG.ENDPOINTS.userStatus(id), { method: "PATCH", body: { active } });
  },
};


/* ==========================================================================
   5. UTILITÁRIOS E ÍCONES
   ========================================================================== */
const $ = (selector, root = document) => root.querySelector(selector);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function getInitials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0][0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function formatDate(value) {
  if (!value) return "—";
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) return value;
  const date = new Date(value);
  return isNaN(date) ? String(value) : new Intl.DateTimeFormat("pt-BR").format(date);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const ICONS = {
  home: '<path d="M3 10.8 12 3l9 7.8"/><path d="M5.4 9.5V21h13.2V9.5M9.4 21v-6.4h5.2V21"/>',
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><path d="M8 8h8v8H8zM12 10v4M10 12h4"/>',
  documents: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h6"/>',
  validation: '<path d="M12 22s8-3.7 8-10V5l-8-3-8 3v7c0 6.3 8 10 8 10Z"/><path d="m8.5 12 2.2 2.2 4.8-4.8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/>',
  arrow: '<path d="M5 12h14M14 7l5 5-5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  review: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.8 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  close: '<path d="m7 7 10 10M17 7 7 17"/>',
  sparkle: '<path d="m12 3 1.2 3.8L17 8l-3.8 1.2L12 13l-1.2-3.8L7 8l3.8-1.2L12 3Z"/><path d="m18.5 14 .7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3ZM5 13l.8 2.2L8 16l-2.2.8L5 19l-.8-2.2L2 16l2.2-.8L5 13Z"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  logout: '<path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10 10 0 0 1 12 5c6.5 0 10 7 10 7a16 16 0 0 1-2.2 3.1M6.6 6.6C3.6 8.3 2 12 2 12s3.5 7 10 7a9.8 9.8 0 0 0 4.1-.9"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
};

function icon(name, size = "md") {
  const cls = size === "sm" ? "icon icon-sm" : size === "lg" ? "icon icon-lg" : "icon";
  return `<svg aria-hidden="true" class="${cls}" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
}


/* ==========================================================================
   6. COMPONENTES E TELAS
   ========================================================================== */
const NAVIGATION = [
  { label: "Início", icon: "home", page: "home" },
  { label: "Analisar documento", icon: "scan", page: "analyze" },
  { label: "Documentos", icon: "documents", page: "documents" },
  { label: "Validações", icon: "validation", page: "validations" },
  { label: "Gerenciar usuários", icon: "users", page: "users", adminOnly: true },
];

const PROCESSING_STEPS = [
  "Documento recebido",
  "Formato identificado",
  "Extraindo informações",
  "Validando dados",
  "Finalizando análise",
];

function statusBadge(status) {
  const cls =
    status === "Validado" || status === "Ativo" ? "badge-ok"
    : status === "Revisar" || status === "Com divergência" ? "badge-warn"
    : status === "Inativo" ? "badge-off"
    : "";
  return `<span class="badge ${cls}">${escapeHtml(status)}</span>`;
}

function pageHeader(title, subtitle, action = "") {
  return `
    <header class="page-header">
      <div style="min-width:0">
        <h1 class="page-title">${escapeHtml(title)}</h1>
        <p class="page-sub">${escapeHtml(subtitle)}</p>
      </div>
      ${action ? `<div class="page-action">${action}</div>` : ""}
    </header>`;
}

function primaryButton(label, attrs, iconName, iconAfter = false) {
  const ic = iconName ? icon(iconName, "sm") : "";
  return `<button type="button" class="btn btn-primary" ${attrs}>${iconAfter ? label + ic : ic + label}</button>`;
}

function flowSteps(current) {
  const steps = ["Envio", "Processamento", "Revisão", "Conclusão"];
  return `
    <nav aria-label="Etapas da análise" class="steps">
      <ol class="steps-list">
        ${steps.map((step, i) => {
          const n = i + 1;
          const cls = n < current ? "done" : n === current ? "active" : "";
          return `
            <li class="step ${cls}" ${n === current ? 'aria-current="step"' : ""}>
              <span class="step-num">${n < current ? icon("check", "sm") : n}</span>
              <span class="step-label">${step}</span>
            </li>`;
        }).join("")}
      </ol>
      <p class="steps-mobile">Etapa ${current} de 4 · ${steps[current - 1]}</p>
    </nav>`;
}

function documentsTable(items) {
  const rows = items.map((d) => `
    <tr class="is-link" tabindex="0" data-action="open-doc" data-id="${escapeHtml(d.id)}">
      <td>
        <div class="doc-cell">
          <div class="doc-icon">${icon("documents", "sm")}</div>
          <span class="doc-name">${escapeHtml(d.name)}</span>
        </div>
      </td>
      <td>${escapeHtml(d.type)}</td>
      <td class="num">${escapeHtml(d.date)}</td>
      <td>${statusBadge(d.status)}</td>
    </tr>`).join("");

  const cards = items.map((d) => `
    <button type="button" class="doc-card" data-action="open-doc" data-id="${escapeHtml(d.id)}">
      <span class="doc-card-top">
        <span class="doc-icon">${icon("documents")}</span>
        <span class="doc-card-main">
          <strong>${escapeHtml(d.name)}</strong>
          <span>${escapeHtml(d.type)} · ${escapeHtml(d.date)}</span>
        </span>
        ${icon("arrow", "sm")}
      </span>
      <span class="doc-card-bottom" style="display:block">${statusBadge(d.status)}</span>
    </button>`).join("");

  return `
    <div class="table-card">
      <table class="table">
        <thead>
          <tr>
            <th style="width:42%">Documento</th>
            <th style="width:22%">Tipo</th>
            <th style="width:18%">Data</th>
            <th style="width:18%">Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="doc-cards">${cards}</div>`;
}

function stateBox({ iconName, kind = "", title, text = "", button = "" }) {
  return `
    <div class="state-box">
      <div class="icon-circle ${kind}">${iconName ? icon(iconName) : ""}</div>
      <p class="state-title">${escapeHtml(title)}</p>
      ${text ? `<p class="state-text">${escapeHtml(text)}</p>` : ""}
      ${button}
    </div>`;
}

const loadingView = () => `
  <div class="state-box" role="status">
    <div class="icon-circle spin"><span class="spinner spinner-lg"></span></div>
    <p class="state-title">Carregando…</p>
  </div>`;

const errorView = (message) =>
  stateBox({
    iconName: "review",
    kind: "err",
    title: "Não foi possível carregar os dados",
    text: message,
    button: `<button type="button" class="link-btn" data-action="retry">Tentar novamente</button>`,
  });

/* ---------- Autenticação ---------- */
function authCard() {
  const a = state.auth;

  if (a.mode === "forgot") {
    return `
      <button type="button" class="link-back" data-action="back-login">${icon("back", "sm")} Voltar para o login</button>
      <div class="auth-head">
        <div class="icon-tile">${icon("lock")}</div>
        <h1 class="auth-title">Recuperar acesso</h1>
        <p class="auth-sub">Informe seu e-mail para receber as orientações de redefinição.</p>
      </div>
      ${a.recoverySent ? `
        <div role="status" class="alert-success alert alert-block">
          <p style="font-weight:600">Orientações enviadas</p>
          <p>${CONFIG.USE_MOCK
            ? "No protótipo, nenhum e-mail real é enviado. Volte ao login e use uma conta demonstrativa."
            : "Se o e-mail estiver cadastrado, você receberá as orientações em instantes."}</p>
        </div>` : `
        <form data-form="recover" class="form" novalidate style="margin-top:28px">
          <div class="field">
            <label for="recovery-email" class="label">E-mail</label>
            <input id="recovery-email" class="input" type="email" autocomplete="email" data-bind="auth-email"
                   value="${escapeHtml(a.email)}" placeholder="voce@empresa.com" />
            ${a.error ? `<p role="alert" class="field-error">${escapeHtml(a.error)}</p>` : ""}
          </div>
          <button type="submit" class="btn btn-primary btn-block" ${a.loading ? "disabled" : ""}>
            ${a.loading ? '<span class="spinner"></span> Enviando...' : "Enviar orientações"}
          </button>
        </form>`}`;
  }

  const busy = a.loading || a.success;
  return `
    <h1 class="auth-title">Boas-vindas</h1>
    <p class="auth-sub">Entre com sua conta para acessar o ambiente Dasu.</p>
    ${CONFIG.USE_MOCK ? `
      <div class="alert alert-warn alert-block"><span><strong>Versão demonstrativa:</strong> a sessão e as permissões são simuladas no navegador.</span></div>` : ""}
    ${state.authNotice ? `<div role="alert" class="alert alert-warn alert-block">${escapeHtml(state.authNotice)}</div>` : ""}
    <form data-form="login" class="form" novalidate>
      <div class="field">
        <label for="login-email" class="label">E-mail</label>
        <input id="login-email" class="input" type="email" autocomplete="username" data-bind="auth-email"
               value="${escapeHtml(a.email)}" placeholder="voce@empresa.com" ${busy ? "disabled" : ""} />
      </div>
      <div class="field">
        <div class="label-row">
          <label for="login-password" class="label">Senha</label>
          <button type="button" class="btn-text" data-action="forgot">Esqueci minha senha</button>
        </div>
        <div class="input-wrap">
          <input id="login-password" class="input input-pw" type="${a.show ? "text" : "password"}"
                 autocomplete="current-password" data-bind="auth-password" value="${escapeHtml(a.password)}"
                 placeholder="Digite sua senha" ${busy ? "disabled" : ""} />
          <button type="button" class="input-icon-btn" data-action="toggle-password"
                  aria-label="${a.show ? "Ocultar senha" : "Mostrar senha"}">${icon(a.show ? "eyeOff" : "eye")}</button>
        </div>
      </div>
      ${a.error ? `<div role="alert" class="alert alert-error">${icon("review", "sm")}<span>${escapeHtml(a.error)}</span></div>` : ""}
      <button type="submit" class="btn btn-primary btn-block ${busy ? "is-loading" : ""}" ${busy ? "disabled" : ""}>
        ${a.success ? `${icon("check", "sm")} Acesso autorizado`
          : a.loading ? '<span class="spinner"></span> Verificando acesso...'
          : "Entrar no Dasu"}
      </button>
    </form>
    ${CONFIG.USE_MOCK ? `
      <div class="demo">
        <p class="demo-title">Contas para demonstração</p>
        <div class="demo-grid">
          <button type="button" class="demo-btn" data-action="fill-demo" data-account="admin@dasu.demo">
            <strong>Administrador</strong><span>Preencher acesso</span>
          </button>
          <button type="button" class="demo-btn" data-action="fill-demo" data-account="usuario@dasu.demo">
            <strong>Usuário comum</strong><span>Preencher acesso</span>
          </button>
        </div>
      </div>` : ""}`;
}

function renderAuth() {
  $("#auth-card").innerHTML = authCard();
  $("#auth-aside-footer").hidden = !CONFIG.USE_MOCK;
}

/* ---------- Estrutura (sidebar / topo mobile) ---------- */
function activePage() {
  if (state.page === "processing") return "analyze";
  if (state.page === "result") return "documents";
  return state.page;
}

function renderSidebar() {
  const { user } = state.session;
  const active = activePage();
  const items = NAVIGATION.filter((i) => !i.adminOnly || user.role === "admin");

  $("#main-navigation").innerHTML = `
    <div class="sidebar-top">
      <div class="sidebar-brand">
        <div class="brand-mark">
          <svg aria-hidden="true" class="icon" viewBox="0 0 18 18" fill="none"><path d="M3 3h12v4H7v2h7v3H7v2h8v1H3V3Z" fill="currentColor"/></svg>
        </div>
        <p>DASU</p>
      </div>
      <button type="button" class="sidebar-close" aria-label="Fechar menu" data-action="close-menu">${icon("close")}</button>
    </div>
    <nav aria-label="Navegação principal" class="nav">
      ${items.map((item) => `
        <button type="button" class="nav-item ${item.page === active ? "active" : ""}"
                ${item.page === active ? 'aria-current="page"' : ""} data-action="navigate" data-page="${item.page}">
          ${icon(item.icon)}${item.label}
        </button>`).join("")}
    </nav>
    <div class="sidebar-bottom">
      ${user.role === "admin" ? `
        <button type="button" class="nav-item nav-item-disabled" disabled title="Configurações estarão disponíveis em breve">
          <span>${icon("settings")}Configurações</span>
          <span class="soon">Em breve</span>
        </button>` : ""}
      <div class="user-row">
        <div class="avatar">${escapeHtml(user.initials)}</div>
        <div class="user-info">
          <p class="user-name">${escapeHtml(user.name)}</p>
          <p class="user-role">${user.role === "admin" ? "Administrador" : "Usuário"}</p>
        </div>
        <button type="button" class="icon-btn" data-action="logout" aria-label="Sair da conta" title="Sair da conta">${icon("logout", "sm")}</button>
      </div>
    </div>`;

  $("#open-menu-btn").innerHTML = icon("menu");
  $("#mobile-avatar").textContent = user.initials;
}

function openMenu() {
  $("#main-navigation").classList.add("open");
  $("#sidebar-backdrop").hidden = false;
  $("#open-menu-btn").setAttribute("aria-expanded", "true");
}
function closeMenu() {
  $("#main-navigation").classList.remove("open");
  $("#sidebar-backdrop").hidden = true;
  $("#open-menu-btn").setAttribute("aria-expanded", "false");
}

/* ---------- Início ---------- */
function homeView({ metrics, docs }) {
  const { user } = state.session;
  const isAdmin = user.role === "admin";
  const cards = [
    { value: metrics.total, label: "Documentos analisados", icon: "documents", tone: "tone-brand" },
    { value: metrics.validated, label: "Validados", icon: "check", tone: "tone-ok" },
    { value: metrics.review, label: "Requerem revisão", icon: "review", tone: "tone-warn" },
  ];

  return `
    ${pageHeader(
      isAdmin ? "Visão geral do sistema" : `Olá, ${user.name.split(" ")[0]}`,
      isAdmin
        ? "Acompanhe o processamento, as validações e a operação da equipe."
        : "Envie documentos e acompanhe suas análises em um só lugar.",
      primaryButton("Analisar documento", 'data-action="navigate" data-page="analyze"', "scan"),
    )}
    ${!isAdmin ? `
      <section class="promo">
        <div>
          <p class="promo-title">Comece uma nova análise</p>
          <p class="promo-text">Envie uma fatura, nota fiscal ou comprovante para extração automática.</p>
        </div>
        ${primaryButton("Enviar documento", 'data-action="navigate" data-page="analyze"', "upload")}
      </section>` : ""}
    <section aria-label="Resumo" class="metrics ${isAdmin ? "metrics-admin" : ""}">
      ${cards.map((m) => `
        <article class="metric">
          <div class="metric-top">
            <div>
              <p class="metric-value">${escapeHtml(m.value)}</p>
              <p class="metric-label">${m.label}</p>
            </div>
            <div class="metric-icon ${m.tone}">${icon(m.icon)}</div>
          </div>
          <div class="metric-bar"></div>
        </article>`).join("")}
    </section>
    ${isAdmin ? `
      <section class="quick-grid">
        <button type="button" class="quick-card" data-action="navigate" data-page="users">
          <span class="icon-tile">${icon("users")}</span>
          <span class="quick-text"><strong>Gerenciar usuários</strong><span>Consulte perfis, permissões e status de acesso.</span></span>
          ${icon("arrow", "sm")}
        </button>
        <button type="button" class="quick-card" data-action="navigate" data-page="validations">
          <span class="icon-tile tile-warn">${icon("review")}</span>
          <span class="quick-text"><strong>Revisões pendentes</strong><span>Priorize documentos que precisam de conferência.</span></span>
          ${icon("arrow", "sm")}
        </button>
      </section>` : ""}
    <section class="section section-lg">
      <div class="section-head">
        <div>
          <h2 class="section-title">Documentos recentes</h2>
          <p class="section-sub">Últimos arquivos enviados para análise</p>
        </div>
        <button type="button" class="link-btn" data-action="navigate" data-page="documents">Ver todos ${icon("arrow", "sm")}</button>
      </div>
      ${docs.length
        ? documentsTable(docs.slice(0, 4))
        : stateBox({ iconName: "documents", title: "Nenhum documento ainda", text: "Envie seu primeiro documento para começar." })}
    </section>
    <div class="updated">Dados atualizados há poucos instantes</div>`;
}

/* ---------- Analisar documento ---------- */
function analyzeView() {
  const a = state.analyze;
  const file = a.file;
  const fileSize = file ? `${(file.size / 1024 / 1024).toFixed(1).replace(".", ",")} MB` : "";
  const types = ["Fatura", "Nota Fiscal", "Comprovante financeiro", "Outro"];

  return `
    ${pageHeader("Analisar documento", "Envie seus documentos para extração e validação inteligente de dados.")}
    ${flowSteps(1)}
    <section class="panel">
      <div class="panel-head">
        <p class="panel-title">Upload do documento</p>
        <p class="panel-sub">Envie uma fatura, nota fiscal ou comprovante financeiro.</p>
      </div>
      <div id="dropzone" class="dropzone ${a.error ? "error" : ""}">
        <div class="dz-inner">
          <div class="dz-icon">${icon("upload", "lg")}</div>
          <p class="dz-title">Envie seu documento</p>
          <p class="dz-text">Arraste e solte o arquivo aqui ou selecione do seu dispositivo.</p>
          <label class="btn btn-outline dz-pick">
            Selecionar arquivo
            <input type="file" class="sr-only" accept=".pdf,.png,.jpg,.jpeg" data-bind="analyze-file" />
          </label>
          <p class="dz-hint">PDF, PNG ou JPG · máximo de 10 MB</p>
          ${a.error ? `<p role="alert" class="dz-error">${icon("review", "sm")}${escapeHtml(a.error)}</p>` : ""}
        </div>
      </div>
      ${file ? `
        <div class="file-row">
          <div class="file-main">
            <div class="doc-icon">${icon("documents")}</div>
            <div class="file-meta">
              <strong>${escapeHtml(file.name)}</strong>
              <span>${escapeHtml((file.name.split(".").pop() || "").toUpperCase())} · ${fileSize}</span>
            </div>
          </div>
          <div class="file-actions">
            <label class="file-replace">Substituir
              <input type="file" class="sr-only" accept=".pdf,.png,.jpg,.jpeg" data-bind="analyze-file" />
            </label>
            <button type="button" class="file-remove" aria-label="Remover arquivo" data-action="remove-file">${icon("close", "sm")}</button>
          </div>
        </div>` : `<div class="file-empty">Nenhum arquivo selecionado</div>`}
      <div class="divider"></div>
      <div>
        <label for="document-type" class="label">Tipo de documento</label>
        <div class="select-wrap">
          <select id="document-type" class="select" data-bind="analyze-type">
            <option value="" disabled ${a.type ? "" : "selected"}>Selecione o tipo de documento</option>
            ${types.map((t) => `<option ${a.type === t ? "selected" : ""}>${t}</option>`).join("")}
          </select>
          <span class="select-chevron">${icon("chevron", "sm")}</span>
        </div>
        <p class="field-hint">Escolha a categoria que melhor descreve o arquivo enviado.</p>
      </div>
      <label class="check-row">
        <input type="checkbox" data-bind="analyze-multiple" ${a.multiple ? "checked" : ""} />
        <span>
          <strong>Este PDF contém vários documentos</strong>
          <span>Utilize esta opção quando cada página do PDF corresponder a um documento diferente.</span>
        </span>
      </label>
      <div class="panel-foot">
        <p>Seus arquivos são processados de forma segura.</p>
        <button type="button" class="btn btn-primary" data-action="start-analysis" ${file && a.type ? "" : "disabled"}>
          ${icon("sparkle", "sm")}Analisar com IA
        </button>
      </div>
    </section>`;
}

/* ---------- Processamento ---------- */
function processingView() {
  const p = state.processing;
  if (!p) return "";

  if (p.error) {
    return `
      ${pageHeader("Processando documento", "A inteligência artificial está extraindo e validando as informações.")}
      ${flowSteps(2)}
      <div style="margin-top:24px">
        ${stateBox({
          iconName: "review", kind: "err", title: "Não foi possível analisar o documento", text: p.error,
          button: `<button type="button" class="link-btn" data-action="back-to-analyze">Voltar e tentar novamente</button>`,
        })}
      </div>`;
  }

  const finished = p.progress >= PROCESSING_STEPS.length;
  return `
    ${pageHeader("Processando documento", "A inteligência artificial está extraindo e validando as informações.")}
    ${flowSteps(finished ? 3 : 2)}
    <section class="panel proc-panel">
      <div class="proc-head">
        <div class="icon-tile">${icon("documents")}</div>
        <div>
          <strong>${escapeHtml(p.name)}</strong>
          <span class="small">${finished ? "Análise concluída com sucesso" : "Processamento em andamento"}</span>
        </div>
        ${statusBadge(finished ? "Validado" : "Processando")}
      </div>
      <div class="timeline" aria-live="polite">
        ${PROCESSING_STEPS.map((step, i) => {
          const done = i < p.progress;
          const active = i === p.progress;
          return `
            <div class="tl-item ${done ? "done" : active ? "active" : ""}">
              ${i < PROCESSING_STEPS.length - 1 ? '<span class="tl-line"></span>' : ""}
              <div class="tl-dot">
                ${done ? icon("check", "sm") : active ? '<span class="spinner spinner-brand"></span>' : "<i></i>"}
              </div>
              <div class="tl-body">
                <p>${step}</p>
                ${active ? "<small>Isso pode levar alguns instantes.</small>" : ""}
              </div>
            </div>`;
        }).join("")}
      </div>
      <div class="proc-foot">
        <button type="button" class="btn btn-primary" data-action="view-result" ${finished ? "" : "disabled"}>
          Ver resultado ${icon("arrow", "sm")}
        </button>
      </div>
    </section>`;
}

/* ---------- Resultado ---------- */
function resultView() {
  const doc = state.currentDoc;
  const r = state.result;
  const hasDivergence = doc.status === "Revisar" && doc.dueDate?.options?.length > 0;
  const showChoice = !r.approved && hasDivergence;

  return `
    ${pageHeader(
      "Resultado da análise",
      "Confira as informações extraídas e valide os dados do documento.",
      statusBadge(r.approved ? "Validado" : "Com divergência"),
    )}
    ${flowSteps(r.approved ? 4 : 3)}
    ${r.approved ? `
      <div role="status" class="banner banner-ok">
        ${icon("check")}
        <span>Documento validado com sucesso.<small>Os dados estão prontos para consulta no histórico.</small></span>
      </div>` : ""}
    <div class="result-grid">
      <section class="panel">
        <h2 class="panel-title">Documento analisado</h2>
        <div class="doc-chip">
          <div class="doc-icon">${icon("documents")}</div>
          <div>
            <strong>${escapeHtml(doc.name)}</strong>
            <span>${escapeHtml(doc.type)}</span>
          </div>
        </div>
        <div class="preview-box">
          <div>
            <div class="icon-tile">${icon("documents", "lg")}</div>
            <p>Pré-visualização do documento</p>
          </div>
        </div>
      </section>
      <section class="panel">
        <div class="panel-head-row">
          <h2 class="panel-title">Informações extraídas</h2>
          <p class="small">Extraído por IA</p>
        </div>
        <div class="fields">
          ${doc.fields.map((f) => `
            <div class="data-field"><p>${escapeHtml(f.label)}</p><p>${escapeHtml(f.value)}</p></div>`).join("")}
          ${doc.dueDate ? `
            <div class="due-box ${showChoice ? "warn" : ""}">
              <div class="due-top">
                <p>Data de vencimento</p>
                ${statusBadge(showChoice ? "Com divergência" : "Validado")}
              </div>
              ${showChoice ? `
                <fieldset>
                  <legend>Selecione a data correta para resolver a divergência:</legend>
                  <div class="due-options">
                    ${doc.dueDate.options.map((o) => `
                      <label class="due-option ${r.selectedDueDate === o.value ? "selected" : ""}">
                        <input type="radio" name="due-date" value="${escapeHtml(o.value)}" data-bind="due-date"
                               ${r.selectedDueDate === o.value ? "checked" : ""} />
                        <span><small>${escapeHtml(o.source)}</small><strong>${escapeHtml(o.value)}</strong></span>
                      </label>`).join("")}
                  </div>
                </fieldset>` : `<p class="due-value">${escapeHtml(r.selectedDueDate)}</p>`}
            </div>` : ""}
        </div>
        ${r.error ? `<div role="alert" class="alert alert-error alert-block">${icon("review", "sm")}<span>${escapeHtml(r.error)}</span></div>` : ""}
        ${showChoice ? `
          <div class="result-actions">
            <button type="button" class="btn btn-primary" data-action="confirm-date" ${r.saving ? "disabled" : ""}>
              ${r.saving ? '<span class="spinner"></span> Salvando...' : `${icon("check", "sm")}Confirmar data e validar`}
            </button>
          </div>` : ""}
      </section>
    </div>`;
}

/* ---------- Documentos ---------- */
function filteredDocuments() {
  const { items, query, status } = state.docs;
  const q = query.trim().toLocaleLowerCase("pt-BR");
  return items.filter((d) =>
    (status === "Todos" || d.status === status) &&
    `${d.name} ${d.type}`.toLocaleLowerCase("pt-BR").includes(q),
  );
}

function documentsResultsHtml() {
  const list = filteredDocuments();
  return list.length
    ? documentsTable(list)
    : stateBox({
        iconName: "search",
        title: "Nenhum documento encontrado",
        text: "Tente alterar a busca ou o filtro selecionado.",
        button: `<button type="button" class="link-btn" data-action="clear-filters">Limpar filtros</button>`,
      });
}

function paintDocuments() {
  const results = $("#docs-results");
  if (!results) return;
  $("#docs-count").textContent = `${plural(filteredDocuments().length, "documento encontrado", "documentos encontrados")}`;
  results.innerHTML = documentsResultsHtml();
}

function documentsView() {
  const { query, status } = state.docs;
  return `
    ${pageHeader("Documentos", "Consulte o histórico de documentos enviados para análise.",
      primaryButton("Analisar documento", 'data-action="navigate" data-page="analyze"', "scan"))}
    <section class="section" style="margin-top:40px">
      <div class="toolbar">
        <div>
          <h2 class="section-title">Histórico de documentos</h2>
          <p id="docs-count" class="section-sub">${plural(filteredDocuments().length, "documento encontrado", "documentos encontrados")}</p>
        </div>
        <div class="toolbar-filters">
          <label class="search-box input-search-wrap">
            <span class="sr-only">Buscar documentos</span>
            <span class="input-lead">${icon("search", "sm")}</span>
            <input id="docs-query" type="search" class="input input-search" data-bind="doc-query"
                   value="${escapeHtml(query)}" placeholder="Buscar por nome ou tipo" />
          </label>
          <label>
            <span class="sr-only">Filtrar por status</span>
            <select class="select-plain" data-bind="doc-status">
              ${["Todos", "Validado", "Revisar", "Processando"].map((s) => `<option ${s === status ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </label>
        </div>
      </div>
      <div id="docs-results">${documentsResultsHtml()}</div>
    </section>`;
}

/* ---------- Validações ---------- */
function validationsView(docs) {
  const review = docs.filter((d) => d.status === "Revisar");
  return `
    ${pageHeader("Validações", "Revise os documentos que apresentam possíveis divergências.")}
    <div class="banner banner-warn" style="margin-top:32px">
      ${icon("review")}
      <span><strong>${plural(review.length, "documento precisa", "documentos precisam")}</strong> da sua revisão.</span>
    </div>
    <section class="section" style="margin-top:28px">
      <div class="section-head" style="display:block">
        <h2 class="section-title">Requerem revisão</h2>
        <p class="section-sub">Selecione um documento para comparar os dados.</p>
      </div>
      ${review.length
        ? documentsTable(review)
        : stateBox({ iconName: "check", kind: "ok", title: "Nenhuma validação pendente", text: "Todos os documentos foram revisados." })}
    </section>`;
}

/* ---------- Usuários ---------- */
function filteredUsers() {
  const q = state.users.query.trim().toLowerCase();
  return state.users.items.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(q));
}

function isSelf(u) {
  const me = state.session.user;
  return String(u.id) === String(me.id) || u.email === me.email;
}

function usersResultsHtml() {
  const list = filteredUsers();
  if (!list.length) {
    return stateBox({ iconName: "search", title: "Nenhum usuário encontrado", text: "Tente buscar por outro nome ou e-mail." });
  }
  const roleLabel = (u) => (u.role === "admin" ? "Administrador" : "Usuário");
  return `
    <div class="table-card">
      <table class="table table-users">
        <thead>
          <tr><th>Usuário</th><th>Perfil</th><th>Último acesso</th><th>Status</th><th>Ação</th></tr>
        </thead>
        <tbody>
          ${list.map((u) => `
            <tr>
              <td><p class="cell-name">${escapeHtml(u.name)}</p><p class="cell-email">${escapeHtml(u.email)}</p></td>
              <td>${roleLabel(u)}</td>
              <td>${escapeHtml(u.lastAccess)}</td>
              <td>${statusBadge(u.active ? "Ativo" : "Inativo")}</td>
              <td>
                <button type="button" class="btn-toggle-sm" data-action="toggle-user" data-id="${escapeHtml(u.id)}" ${isSelf(u) ? "disabled" : ""}>
                  ${u.active ? "Desativar" : "Ativar"}
                </button>
              </td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="doc-cards">
      ${list.map((u) => `
        <article class="user-card">
          <div class="user-card-top">
            <div><p class="cell-name">${escapeHtml(u.name)}</p><p class="cell-email">${escapeHtml(u.email)}</p></div>
            ${statusBadge(u.active ? "Ativo" : "Inativo")}
          </div>
          <dl>
            <div><dt>Perfil</dt><dd>${roleLabel(u)}</dd></div>
            <div><dt>Último acesso</dt><dd>${escapeHtml(u.lastAccess)}</dd></div>
          </dl>
          <button type="button" class="btn-toggle" data-action="toggle-user" data-id="${escapeHtml(u.id)}" ${isSelf(u) ? "disabled" : ""}>
            ${u.active ? "Desativar acesso" : "Ativar acesso"}
          </button>
        </article>`).join("")}
    </div>`;
}

function paintUsers() {
  const results = $("#users-results");
  if (!results) return;
  $("#users-count").textContent = plural(filteredUsers().length, "usuário encontrado", "usuários encontrados");
  results.innerHTML = usersResultsHtml();
}

function usersView() {
  return `
    ${pageHeader("Gerenciar usuários", CONFIG.USE_MOCK
      ? "Consulte os perfis e controle o acesso ao ambiente demonstrativo."
      : "Consulte os perfis e controle o acesso ao ambiente.")}
    ${CONFIG.USE_MOCK ? `
      <div class="banner banner-warn" style="margin-top:32px;align-items:flex-start">
        <span><strong>Controle demonstrativo:</strong> alterações de status são mantidas somente enquanto esta página estiver aberta.</span>
      </div>` : ""}
    <section class="section" style="margin-top:28px">
      <div class="toolbar">
        <div>
          <h2 class="section-title">Usuários e permissões</h2>
          <p id="users-count" class="section-sub">${plural(filteredUsers().length, "usuário encontrado", "usuários encontrados")}</p>
        </div>
        <label class="search-box input-search-wrap">
          <span class="sr-only">Buscar usuários</span>
          <span class="input-lead">${icon("search", "sm")}</span>
          <input type="search" class="input input-search" data-bind="user-query"
                 value="${escapeHtml(state.users.query)}" placeholder="Buscar usuário" />
        </label>
      </div>
      <div id="users-results">${usersResultsHtml()}</div>
    </section>`;
}

function unauthorizedView() {
  return `
    <div class="state-box state-box-narrow">
      <div class="icon-circle">${icon("lock")}</div>
      <h1 class="state-title" style="font-size:20px">Acesso não autorizado</h1>
      <p class="state-text" style="font-size:14px;line-height:1.7">Seu perfil não possui permissão para acessar esta área administrativa.</p>
      <div style="margin-top:24px;display:flex;justify-content:center">
        ${primaryButton("Voltar ao painel", 'data-action="navigate" data-page="home"')}
      </div>
    </div>`;
}


/* ==========================================================================
   7. ESTADO, NAVEGAÇÃO E EVENTOS
   ========================================================================== */
const state = {
  session: null,       // { token, user, expiresAt }
  page: "home",
  authNotice: "",
  navId: 0,            // evita que respostas antigas sobrescrevam a tela atual
  auth: { mode: "login", email: "", password: "", show: false, loading: false, success: false, error: "", recoverySent: false },
  docs: { items: [], query: "", status: "Todos" },
  users: { items: [], query: "" },
  analyze: { file: null, type: "", multiple: false, error: "" },
  processing: null,    // { name, progress, apiDone, result, error, timer }
  currentDoc: null,
  resultLoadId: null,  // quando definido, a tela de resultado busca esse documento na API
  result: { selectedDueDate: "", approved: true, saving: false, error: "" },
  sessionTimer: null,
};

const root = () => $("#page-root");

/* ---------- Sessão ---------- */
function readSession() {
  try {
    const raw = localStorage.getItem(CONFIG.SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session.user || !["admin", "user"].includes(session.user.role) || session.expiresAt <= Date.now()) {
      localStorage.removeItem(CONFIG.SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    localStorage.removeItem(CONFIG.SESSION_KEY);
    return null;
  }
}

function startSession(session) {
  state.session = session;
  localStorage.setItem(CONFIG.SESSION_KEY, JSON.stringify(session));
  clearTimeout(state.sessionTimer);
  state.sessionTimer = setTimeout(
    () => expireSession("Sua sessão expirou. Entre novamente para continuar."),
    Math.max(session.expiresAt - Date.now(), 0),
  );
}

function endSession(notice) {
  clearTimeout(state.sessionTimer);
  clearInterval(state.processing?.timer);
  localStorage.removeItem(CONFIG.SESSION_KEY);
  state.session = null;
  state.page = "home";
  state.processing = null;
  state.currentDoc = null;
  state.analyze = { file: null, type: "", multiple: false, error: "" };
  state.docs = { items: [], query: "", status: "Todos" };
  state.users = { items: [], query: "" };
  state.authNotice = notice;
  state.auth = { mode: "login", email: "", password: "", show: false, loading: false, success: false, error: "", recoverySent: false };
  closeMenu();
  showAuth();
}

const expireSession = (notice) => endSession(notice);

function showAuth() {
  $("#app-view").hidden = true;
  $("#auth-view").hidden = false;
  renderAuth();
}

function showApp() {
  $("#auth-view").hidden = true;
  $("#app-view").hidden = false;
  state.page = "home";
  state.navId++;
  renderSidebar();
  renderPage();
}

/* ---------- Navegação ---------- */
function navigate(page) {
  state.page = page;
  state.navId++;
  closeMenu();
  renderSidebar();
  renderPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function openDocument(id) {
  state.resultLoadId = id;
  navigate("result");
}

function setCurrentDoc(doc) {
  state.currentDoc = doc;
  state.result = {
    selectedDueDate: doc.dueDate?.value ?? "",
    approved: doc.status !== "Revisar",
    saving: false,
    error: "",
  };
}

async function loadAndRender(loader, view, after) {
  const id = state.navId;
  root().innerHTML = loadingView();
  try {
    const data = await loader();
    if (id !== state.navId) return;
    root().innerHTML = view(data);
    after?.();
  } catch (err) {
    if (id !== state.navId || err.status === 401) return;
    root().innerHTML = errorView(err.message);
  }
}

function renderPage() {
  switch (state.page) {
    case "home":
      loadAndRender(
        async () => {
          const [metrics, docs] = await Promise.all([api.getMetrics(), api.getDocuments()]);
          state.docs.items = docs;
          return { metrics, docs };
        },
        homeView,
      );
      break;

    case "analyze":
      root().innerHTML = analyzeView();
      break;

    case "processing":
      root().innerHTML = processingView();
      break;

    case "result":
      if (state.resultLoadId !== null) {
        const docId = state.resultLoadId;
        loadAndRender(
          () => api.getDocument(docId),
          (doc) => {
            setCurrentDoc(doc);
            state.resultLoadId = null;
            return resultView();
          },
        );
      } else if (state.currentDoc) {
        root().innerHTML = resultView();
      } else {
        navigate("documents");
      }
      break;

    case "documents":
      loadAndRender(
        async () => { state.docs.items = await api.getDocuments(); },
        documentsView,
      );
      break;

    case "validations":
      loadAndRender(() => api.getDocuments(), validationsView);
      break;

    case "users":
      if (state.session.user.role !== "admin") {
        root().innerHTML = unauthorizedView();
        break;
      }
      loadAndRender(
        async () => { state.users.items = await api.getUsers(); },
        usersView,
      );
      break;
  }
}

/* ---------- Upload ---------- */
const ACCEPTED_TYPES = ["application/pdf", "image/png", "image/jpeg"];
const MAX_FILE_SIZE = 10 * 1024 * 1024;

function selectFile(file) {
  if (!file) return;
  const a = state.analyze;
  if (!ACCEPTED_TYPES.includes(file.type)) {
    a.file = null;
    a.error = "Formato não aceito. Selecione um arquivo PDF, PNG ou JPG.";
  } else if (file.size > MAX_FILE_SIZE) {
    a.file = null;
    a.error = "O arquivo ultrapassa 10 MB. Reduza o tamanho e tente novamente.";
  } else {
    a.file = file;
    a.error = "";
  }
  root().innerHTML = analyzeView();
}

/* ---------- Processamento ---------- */
function startAnalysis() {
  const { file, type, multiple } = state.analyze;
  if (!file || !type) return;

  clearInterval(state.processing?.timer);
  const p = { name: file.name, progress: 2, apiDone: false, result: null, error: "", timer: null };
  state.processing = p;
  navigate("processing");

  const lastStep = PROCESSING_STEPS.length - 1;
  const repaint = () => { if (state.page === "processing" && state.processing === p) root().innerHTML = processingView(); };

  p.timer = setInterval(() => {
    if (p.progress < lastStep) {
      p.progress++;
    } else if (p.apiDone) {
      p.progress = PROCESSING_STEPS.length;
      clearInterval(p.timer);
    }
    repaint();
  }, 850);

  api.analyzeDocument({ file, type, multiple })
    .then((doc) => { p.result = doc; p.apiDone = true; })
    .catch((err) => { clearInterval(p.timer); p.error = err.message; repaint(); });
}

/* ---------- Ações (delegação de cliques) ---------- */
const actions = {
  navigate: (el) => navigate(el.dataset.page),
  "open-doc": (el) => openDocument(el.dataset.id),
  "open-menu": () => openMenu(),
  "close-menu": () => closeMenu(),
  logout: () => endSession("Você saiu da sua conta com segurança."),
  retry: () => renderPage(),
  "clear-filters": () => {
    state.docs.query = "";
    state.docs.status = "Todos";
    root().innerHTML = documentsView();
  },

  /* autenticação */
  forgot: () => { Object.assign(state.auth, { mode: "forgot", error: "", recoverySent: false }); renderAuth(); },
  "back-login": () => { Object.assign(state.auth, { mode: "login", error: "", recoverySent: false }); renderAuth(); },
  "toggle-password": () => { state.auth.show = !state.auth.show; renderAuth(); $("#login-password")?.focus(); },
  "fill-demo": (el) => {
    const email = el.dataset.account;
    Object.assign(state.auth, { email, password: MOCK.accounts[email].password, error: "" });
    renderAuth();
  },

  /* análise */
  "remove-file": () => { state.analyze.file = null; root().innerHTML = analyzeView(); },
  "start-analysis": () => startAnalysis(),
  "back-to-analyze": () => navigate("analyze"),
  "view-result": () => {
    const p = state.processing;
    if (!p?.result) return;
    setCurrentDoc(p.result);
    state.resultLoadId = null;
    state.analyze = { file: null, type: "", multiple: false, error: "" };
    navigate("result");
  },

  /* resultado */
  "confirm-date": async () => {
    const r = state.result;
    r.saving = true;
    r.error = "";
    root().innerHTML = resultView();
    try {
      await api.validateDocument(state.currentDoc.id, r.selectedDueDate);
      state.currentDoc.status = "Validado";
      r.approved = true;
    } catch (err) {
      if (err.status === 401) return;
      r.error = err.message;
    }
    r.saving = false;
    if (state.page === "result") root().innerHTML = resultView();
  },

  /* usuários */
  "toggle-user": async (el) => {
    const user = state.users.items.find((u) => String(u.id) === el.dataset.id);
    if (!user || isSelf(user)) return;
    el.disabled = true;
    try {
      await api.setUserActive(user.id, !user.active);
      user.active = !user.active;
    } catch (err) {
      if (err.status !== 401) alert(err.message);
    }
    paintUsers();
  },
};

document.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el || el.disabled) return;
  actions[el.dataset.action]?.(el, event);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMenu();
  const row = event.target.closest?.("tr[data-action]");
  if (row && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    row.click();
  }
});

/* ---------- Campos (input / change) ---------- */
document.addEventListener("input", (event) => {
  const el = event.target;
  switch (el.dataset?.bind) {
    case "auth-email": state.auth.email = el.value; break;
    case "auth-password": state.auth.password = el.value; break;
    case "doc-query": state.docs.query = el.value; paintDocuments(); break;
    case "user-query": state.users.query = el.value; paintUsers(); break;
  }
});

document.addEventListener("change", (event) => {
  const el = event.target;
  switch (el.dataset?.bind) {
    case "analyze-file": selectFile(el.files?.[0]); break;
    case "analyze-type": state.analyze.type = el.value; root().innerHTML = analyzeView(); break;
    case "analyze-multiple": state.analyze.multiple = el.checked; break;
    case "doc-status": state.docs.status = el.value; paintDocuments(); break;
    case "due-date": state.result.selectedDueDate = el.value; root().innerHTML = resultView(); break;
  }
});

/* ---------- Arrastar e soltar ---------- */
document.addEventListener("dragover", (event) => {
  const zone = event.target.closest?.("#dropzone");
  if (!zone) return;
  event.preventDefault();
  zone.classList.add("drag");
});
document.addEventListener("dragleave", (event) => {
  const zone = event.target.closest?.("#dropzone");
  if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove("drag");
});
document.addEventListener("drop", (event) => {
  const zone = event.target.closest?.("#dropzone");
  if (!zone) return;
  event.preventDefault();
  zone.classList.remove("drag");
  selectFile(event.dataTransfer.files[0]);
});

/* ---------- Formulários ---------- */
document.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-form]");
  if (!form) return;
  event.preventDefault();
  const a = state.auth;

  if (form.dataset.form === "login") {
    a.error = "";
    if (!a.email.trim() || !a.password) {
      a.error = "Preencha o e-mail e a senha para continuar.";
      renderAuth();
      return;
    }
    a.loading = true;
    renderAuth();
    try {
      const { token, user } = await api.login(a.email.trim(), a.password);
      a.loading = false;
      a.success = true;
      renderAuth();
      await wait(450);
      startSession({ token, user, expiresAt: Date.now() + CONFIG.SESSION_MINUTES * 60 * 1000 });
      state.authNotice = "";
      a.success = false;
      a.password = "";
      showApp();
    } catch (err) {
      a.loading = false;
      a.error = err.message;
      renderAuth();
    }
  }

  if (form.dataset.form === "recover") {
    a.error = "";
    if (!a.email.trim() || !a.email.includes("@")) {
      a.error = "Informe um e-mail válido para receber as orientações.";
      renderAuth();
      return;
    }
    a.loading = true;
    renderAuth();
    try {
      await api.recoverPassword(a.email.trim());
      a.recoverySent = true;
    } catch (err) {
      a.error = err.message;
    }
    a.loading = false;
    renderAuth();
  }
});

/* ---------- Inicialização ---------- */
(function init() {
  const session = readSession();
  if (session) {
    startSession(session);
    showApp();
  } else {
    showAuth();
  }
})();
