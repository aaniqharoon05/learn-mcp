const pageStyles = `
  :root{font:16px system-ui;color:#17202a;background:#f5f7f8}*{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
  main{width:min(440px,100%);background:white;border:1px solid #dce3e8;border-radius:16px;padding:28px;box-shadow:0 12px 32px #15253612}
  h1{font-size:1.5rem;margin:0 0 8px}p{color:#46545f;line-height:1.5}label{display:block;font-weight:600;margin:16px 0 6px}
  input,select{width:100%;padding:11px;border:1px solid #9baab5;border-radius:8px;font:inherit}button{width:100%;padding:12px;margin-top:18px;border:0;border-radius:8px;background:#155e4b;color:white;font:inherit;font-weight:700;cursor:pointer}
  button.secondary{background:#e9eff2;color:#17202a}#status{min-height:1.5em;color:#a12622}a{color:#155e4b}
`;

function html(title: string, content: string, script: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Stockroom</title><style>${pageStyles}</style></head><body><main>${content}<p id="status" role="status"></p></main><script>${script}</script></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

const signedQueryScript = `
function signedOAuthQuery(){const p=new URLSearchParams(location.search);if(!p.has('sig'))return undefined;const names=new Set(p.getAll('ba_param'));const out=new URLSearchParams();for(const [k,v] of p.entries())if(k==='sig'||k==='ba_param'||names.has(k))out.append(k,v);return out.toString()}
async function post(path,body){const r=await fetch('/api/auth'+path,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.message||data.error_description||data.error||'Request failed.');return data}
async function resume(created){const invitation=new URLSearchParams(location.search).get('invitation');if(invitation){location.assign('/accept-invitation?invitation='+encodeURIComponent(invitation));return}const list=await fetch('/api/auth/organization/list',{credentials:'same-origin'});if(!list.ok)throw new Error('Could not load your companies.');const orgs=await list.json();if(!Array.isArray(orgs)||!orgs.length)throw new Error('No company is linked to this account.');if(orgs.length>1){location.assign('/select-company'+location.search);return}await post('/organization/set-active',{organizationId:orgs[0].id});const q=signedOAuthQuery();const d=await post('/oauth2/continue',{...(created?{created:true}:{postLogin:true}),...(q?{oauth_query:q}:{})});if(!d.url)throw new Error('Authorization could not continue.');location.assign(d.url)}
`;

export function signInPage(): Response {
  return html(
    "Sign in",
    `<h1>Sign in to Stockroom</h1><p>Sign in or create an account to connect this MCP server.</p>
    <form id="auth-form"><label for="name" id="name-label" hidden>Name</label><input id="name" name="name" autocomplete="name" placeholder="Your name" hidden>
    <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
    <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" minlength="8" required>
    <button id="submit">Sign in</button></form><button class="secondary" id="toggle" type="button">Create a new account</button>
    <p>Or sign in with your company's identity provider:</p><button class="secondary" id="sso" type="button">Continue with company SSO</button>`,
    `${signedQueryScript}
      let signup=false;const form=document.querySelector('#auth-form'),status=document.querySelector('#status'),button=document.querySelector('#submit');
      document.querySelector('#toggle').onclick=()=>{signup=!signup;document.querySelector('#name').hidden=!signup;document.querySelector('#name-label').hidden=!signup;document.querySelector('#name').required=signup;button.textContent=signup?'Create account':'Sign in';document.querySelector('#toggle').textContent=signup?'I already have an account':'Create a new account'};
      form.onsubmit=async e=>{e.preventDefault();status.textContent='';button.disabled=true;const data=Object.fromEntries(new FormData(form));try{await post(signup?'/sign-up/email':'/sign-in/email',{...(signup?{name:data.name}:{}),email:data.email,password:data.password});await resume(signup)}catch(err){status.textContent=err.message}finally{button.disabled=false}};
      document.querySelector('#sso').onclick=async()=>{const ssoButton=document.querySelector('#sso');status.textContent='';ssoButton.disabled=true;try{const callbackURL=location.origin+location.pathname+location.search;const d=await post('/sign-in/sso',{email:document.querySelector('#email').value.trim(),callbackURL,errorCallbackURL:callbackURL});if(!d.url)throw new Error('Company sign-in could not start.');location.assign(d.url)}catch(err){status.textContent=err.message;ssoButton.disabled=false}};
      (async()=>{try{const r=await fetch('/api/auth/get-session',{credentials:'same-origin'});if(r.ok&&await r.json())await resume(false)}catch{}})();`,
  );
}

export function consentPage(requestUrl: string): Response {
  const url = new URL(requestUrl);
  const clientId = url.searchParams.get("client_id") ?? "MCP client";
  const clientName = (() => {
    try {
      return new URL(clientId).host || clientId;
    } catch {
      return clientId;
    }
  })();
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const safeName = escapeHtml(clientName);
  const safeScopes = scopes.map(escapeHtml).join(", ") || "basic access";
  return html(
    "Approve access",
    `<h1>Approve access</h1><p><strong>${safeName}</strong> is requesting access to your Stockroom account.</p><p>Requested permissions: ${safeScopes}</p>
    <button id="approve">Approve</button><button class="secondary" id="deny">Deny</button>`,
    `${signedQueryScript}
      const status=document.querySelector('#status');async function decide(accept){status.textContent='';try{const q=signedOAuthQuery();const d=await post('/oauth2/consent',{accept,...(q?{oauth_query:q}:{})});if(!d.url)throw new Error('Authorization could not continue.');location.assign(d.url)}catch(err){status.textContent=err.message}}
      document.querySelector('#approve').onclick=()=>decide(true);document.querySelector('#deny').onclick=()=>decide(false);`,
  );
}

export function selectCompanyPage(): Response {
  return html(
    "Select a company",
    `<h1>Select your company</h1><p>Choose the company this MCP connection may access.</p>
    <label for="company">Company</label><select id="company" required></select>
    <button id="continue">Continue</button>`,
    `${signedQueryScript}
      const status=document.querySelector('#status'),select=document.querySelector('#company'),button=document.querySelector('#continue');
      (async()=>{try{const r=await fetch('/api/auth/organization/list',{credentials:'same-origin'});if(!r.ok)throw new Error('Could not load your companies.');const orgs=await r.json();if(!Array.isArray(orgs)||!orgs.length)throw new Error('No company is linked to this account.');for(const org of orgs){const option=document.createElement('option');option.value=org.id;option.textContent=org.name;select.append(option)}}catch(err){status.textContent=err.message}})();
      button.onclick=async()=>{status.textContent='';button.disabled=true;try{await post('/organization/set-active',{organizationId:select.value});const q=signedOAuthQuery();const d=await post('/oauth2/continue',{postLogin:true,...(q?{oauth_query:q}:{})});if(!d.url)throw new Error('Authorization could not continue.');location.assign(d.url)}catch(err){status.textContent=err.message;button.disabled=false}};`,
  );
}

export function acceptInvitationPage(): Response {
  return html(
    "Accept invitation",
    `<h1>Accept company invitation</h1><p>Sign in first. The invitation is accepted only when your signed-in, verified email matches the invitation.</p><button id="accept">Accept invitation</button>`,
    `${signedQueryScript}
      const status=document.querySelector('#status'),button=document.querySelector('#accept');
      button.onclick=async()=>{button.disabled=true;status.textContent='';try{const id=new URLSearchParams(location.search).get('invitation');if(!id)throw new Error('Invitation ID is missing.');const session=await fetch('/api/auth/get-session',{credentials:'same-origin'});if(!session.ok||!await session.json()){location.assign('/sign-in'+location.search);return}const result=await post('/organization/accept-invitation',{invitationId:id});status.textContent='Invitation accepted. Reconnect your MCP client and choose this company.';button.hidden=true;if(result.member)status.textContent='Invitation accepted. Reconnect your MCP client and choose this company.'}catch(err){status.textContent=err.message;button.disabled=false}};`,
  );
}

export function verifyEmailPage(): Response {
  return html(
    "Verify your email",
    `<h1>Verify your email</h1>
    <p>Check your email inbox for the verification link.</p>
    <p>In local development, the link is printed in the server console. Open it to verify your email.</p>
    <p id="status" role="status"></p>`,
    `${signedQueryScript}
      const status=document.querySelector('#status');
      const token=new URLSearchParams(location.search).get('token');
      if(!token){
        status.textContent='No verification token found in the link.';
      }else{
        status.textContent='Verifying...';
        // Better Auth's GET endpoint verifies the signed token and sets
        // emailVerified in the auth DB. Omit callbackURL so it returns JSON.
        fetch('/api/auth/verify-email?token='+encodeURIComponent(token),{
          method:'GET',credentials:'same-origin'
        }).then(async r=>{
          const d=await r.json().catch(()=>({}));
          if(!r.ok||!d.status)throw new Error(d.message||d.error_description||d.error||'Verification failed.');
          status.textContent='Email verified. You can now sign in.';
        }).catch(err=>{status.textContent=err.message;});
      };`,
  );
}

function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}
