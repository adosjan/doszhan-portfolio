import {prepareVoice,cancelVoice,renderVoice} from "./neural.js";
const ru = document.documentElement.lang === "ru";
const strings = (russian, english) => ru ? russian : english;
const ui = id => document.getElementById(id);
const thread = ui("sales-thread");
const message = ui("sales-message");
const industryButtons = [...document.querySelectorAll("[data-industry]")];
const prompts = {
  auto: strings(["Нужен автомобиль для семьи до 14 млн ₸", "Почему кроссовер дороже седана?"], ["I need a family car under 14 million KZT", "Why pay more for a crossover?"]),
  realty: strings(["Ищу двухкомнатную квартиру в Алматы до 45 млн ₸", "Что можно взять, если бюджет меньше?"], ["I need a two-room apartment in Almaty under 45 million KZT", "What if my budget is lower?"]),
  dental: strings(["Какие услуги есть до 30 000 ₸?", "Можно уточнить стоимость консультации?"], ["Which services are under 30,000 KZT?", "How much is an initial consultation?"]),
  shop: strings(["Ищу подарок до 25 000 ₸", "Что подойдёт для работы за ноутбуком?"], ["I am looking for a gift under 25,000 KZT", "What would work for a laptop setup?"]),
};
const errors = {
  rate_limit: strings("Слишком много запросов. Повторите через минуту.","Too many requests. Try again in a minute."),
  model_unavailable: strings("Модель сейчас не отвечает. Повторите запрос чуть позже.", "The model is unavailable. Please try again shortly."),
  model_busy: strings("ИИ уже отвечает на другой запрос. Повторите через несколько секунд.", "The model is answering another request. Please try again in a few seconds."),
  contact_in_chat: strings("Для контакта используйте отдельную форму с согласием.", "Use the separate consent form for contact details."),
  consent_required: strings("Для отправки заявки нужно ваше согласие.", "Consent is required to submit a request."),
  invalid_contact: strings("Укажите email или телефон в международном формате.", "Enter an email or an international phone number."),
  demo_contact_only: strings("В демо доступны только тестовые данные.", "Only sample contact details are accepted in the demo."),
  session_limit: strings("Лимит сообщений. Начните новый диалог.", "Message limit reached. Start a new conversation."),
  conversation_required: strings("Сначала отправьте сообщение менеджеру.", "Send a message to the assistant first."),
};
let config, industry, session, busy = false, retry = null, polling, standalone;

async function api(action, body,signal) {
  if(standalone)return standalone.call(action,body);
  const options = body ? {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
  } : {};
  const response = await fetch("/api/sales/" + action, {...options,signal});
  if (!(response.headers.get("Content-Type") ?? "").includes("application/json")) throw Error("offline");
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

function setStatus(text, error = false) {
  ui("sales-status").textContent = text;
  ui("sales-status").classList.toggle("sales-error", error);
}

function report(error) {
  setStatus(errors[error.message] ?? strings("Локальный сервер недоступен. Проверьте подключение и повторите.", "The local server is unavailable. Check the connection and try again."), true);
}

function addMessage(text, role, items = []) {
  const node = document.createElement("div");
  node.className = "sales-message " + role;
  const who = document.createElement("span");
  who.className = "sales-sr";
  who.textContent = role === "user" ? strings("Вы. ", "You. ") : strings("ИИ-менеджер. ", "AI assistant. ");
  node.append(who, document.createTextNode(text));
  const format = new Intl.NumberFormat(ru ? "ru-KZ" : "en-KZ");
  for (const item of items) {
    const card = document.createElement("span");
    card.className = "sales-item";
    const title = document.createElement("strong");
    title.textContent = item.name + " · " + format.format(item.price) + " ₸";
    card.append(title, document.createElement("br"), document.createTextNode(item.detail));
    node.append(card);
  }
  thread.append(node);
  thread.scrollTop = thread.scrollHeight;
  return node;
}

function updateFields(data) {
  ui("sales-need").textContent = data.need || "—";
  ui("sales-budget").textContent = data.budget || "—";
}

function setBusy(value) {
  busy = value;
  if(ui("dictate"))ui("dictate").disabled=!session||!Recognition;
  industryButtons.forEach(button => {
    button.disabled = value || !config?.industries.includes(button.dataset.industry);
  });
  ui("sales-reset").disabled = value || !session;
  ui("sales-send").disabled = value || !session;
  if(ui("listen"))ui("listen").disabled=value||!session;
  ui("sales-show-lead").disabled = value || !thread.querySelector(".user");
  ui("sales-submit").disabled = value;
  message.readOnly = !session;
}

function greeting() {
  return strings("Здравствуйте! Я ваш персональный менеджер. Чем могу вам помочь?", "Hello! Tell me what you’re looking for. I’ll clarify the details and show options from the catalogue.");
}

function ready() {
  setStatus(config.available ? strings("Готов к диалогу", "Ready to chat")+" · "+config.model :
    strings("Готов к подбору по каталогу · Ollama не отвечает", "Ready for catalogue matching · Ollama is not responding"), !config.available);
}

function storageKey() {
  return "doszhan-sales:" + config.mode + ":" + (ru ? "ru" : "en") + ":" + industry;
}
const activeKey = () => "sales-active:" + config.mode + ":" + document.documentElement.lang;

function displayLead(lead) {
  if (!lead) return;
  const states = {
    demo: strings("Тестовая заявка сохранена локально. В Telegram ничего не отправлено.", "Sample request saved locally. Nothing was sent to Telegram."),
    pending: strings("Заявка сохранена и ждёт отправки в Telegram.", "Request saved; Telegram delivery is queued."),
    sending: strings("Заявка отправляется в Telegram.", "Sending your request to Telegram."),
    sent: strings("Заявка передана в Telegram.", "Request delivered to Telegram."),
    review: strings("Заявка сохранена. Подтверждение доставки пока не получено.", "Request saved. Delivery has not been confirmed."),
    failed: strings("Заявка сохранена. Telegram не принял её.", "Request saved. Telegram rejected the delivery."),
  };
  ui("sales-lead-result").textContent = states[lead.status] + " ID " + lead.id;
  ui("sales-lead-form").hidden = false;
  ui("sales-submit").hidden = true;
}

async function selectIndustry(next, reset = false) {
  if (busy) return;
  stopAudio();
  listener?.abort();
  industry = next;
  clearTimeout(polling);
  session = null;
  retry = null;
  message.value = "";
  setBusy(true);
  industryButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.industry === next)));
  thread.replaceChildren();
  ui("sales-lead-form").reset();
  ui("sales-lead-form").hidden = true;
  ui("sales-submit").hidden = false;
  ui("sales-lead-result").textContent = "";
  addMessage(greeting(), "assistant");
  updateFields({});
  const chips = ui("sales-prompts");
  chips.replaceChildren();
  if (config.mode === "demo") {
    for (const example of prompts[industry]) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = example;
      chip.addEventListener("click", () => {
        if (!busy && session) { message.value = example; message.focus(); }
      });
      chips.append(chip);
    }
  }
  try {
    if (!reset) session = sessionStorage.getItem(storageKey());
    if (session) {
      try {
        const history = await api("history", {session});
        for (const turn of history.turns) renderTurn(turn);
        updateFields(history);
        displayLead(history.lead);
        if (["sending","pending"].includes(history.lead?.status)) pollLead(session);
      } catch (error) {
        if (error.message !== "unknown_session") throw error;
        session = null;
      }
    }
    if (!session) {
      session = (await api("session", {industry, language: ru ? "ru" : "en"})).session;
      sessionStorage.setItem(storageKey(), session);
    }
    sessionStorage.setItem(activeKey(),industry);
    ready();
  } catch (error) {
    report(error);
  } finally {
    setBusy(false);
  }
}

function renderTurn(turn) {
  addMessage(turn.question, "user");
  addMessage(turn.reply, "assistant", turn.items);
}

ui("sales-chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  const text = message.value.trim();
  if (!session || busy || !text) return;
  setBusy(true);
  setStatus(strings("ИИ готовит ответ…", "The model is preparing a reply…"));
  const request = retry?.text === text ? retry.request : crypto.randomUUID();
  retry = {text, request};
  const pendingMessage = addMessage(text, "user");
  stopAudio();
  const run=playId,aloud=ui("sound").checked,read=aloud&&!ui("voice").value.startsWith("system");
  let spoken=0;
  function narrate(text,final=false){
    if(!aloud||read||run!==playId)return;
    const pieces=text.slice(spoken).match(/.+?[.!?…](?=\s|$)/gs);
    if(pieces)for(const part of pieces){
      const end=text.indexOf(part,spoken)+part.length;
      if(end<=spoken)continue;
      speakLocal(text.slice(spoken,end),run);
      spoken=end;
    }
    if(final&&text.slice(spoken).trim())speakLocal(text.slice(spoken),run);
  }
  message.value="";
  let draft;
  try {
    const response=standalone?await api("chat",{session,text,request}):await fetch("/api/sales/chat",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({session,text,request,stream:true,read})});
    if(!response.ok)throw Error((await response.json()).error);
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending="",turn;
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      pending+=value;
      const lines=pending.split("\n");
      pending=lines.pop();
      for(const line of lines){
        const event=JSON.parse(line);
        if(event.error)throw Error(event.error);
        if(event.text){
          draft??=addMessage("","assistant");
          draft.textContent=event.text; narrate(event.text);
          thread.scrollTop=thread.scrollHeight;
        }
        if(event.ticket&&read&&run===playId)enqueue({ticket:event.ticket},run);
        if(event.turn)turn=event.turn;
      }
    }
    if(!turn)throw Error("offline");
    draft?.remove();
    addMessage(turn.reply, "assistant", turn.items);
    updateFields(turn);
    narrate(turn.reply,true);
    retry = null;
    setStatus(strings("Ответ получен", "Reply received") + " · " + (turn.source==="ollama"?config.model:strings("Каталог","Catalogue")));
  } catch (error) {
    stopAudio();
    draft?.remove();
    pendingMessage.remove();
    if(!message.value)message.value=text;
    report(error);
  } finally {
    setBusy(false);
    message.focus();
  }
});

ui("sales-show-lead").addEventListener("click", () => {
  ui("sales-lead-form").hidden = false;
  ui("sales-consent").focus();
});

async function pollLead(token, attempts = 20) {
  if (session !== token || !attempts) return;
  try {
    const {lead} = await api("history", {session: token});
    if (session !== token) return;
    displayLead(lead);
    if (lead && ["pending", "sending"].includes(lead.status)) {
      polling = setTimeout(() => pollLead(token, attempts - 1), 2000);
    }
  } catch (error) { report(error); }
}

ui("sales-lead-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!session || busy) return;
  const demo = config.mode === "demo";
  if (!ui("sales-consent").checked) return;
  setBusy(true);
  try {
    const {lead} = await api("lead", {session, consent: true,
      name: demo ? "Demo" : ui("sales-name").value,
      contact: demo ? "demo@example.test" : ui("sales-contact").value});
    displayLead(lead);
    ui("sales-name").value = "";
    ui("sales-contact").value = "";
    if (!demo) pollLead(session);
  } catch (error) { report(error); }
  finally { setBusy(false); }
});

industryButtons.forEach(button => button.addEventListener("click", () => selectIndustry(button.dataset.industry)));
ui("sales-reset").addEventListener("click", () => selectIndustry(industry, true));

const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
let listener,player,playId=0,controller,release,queue=Promise.resolve();
function stopAudio(){
  cancelVoice();
  document.body.classList.remove("speaking");
  ui("sample").querySelector("b").textContent="▶";
  window.speechSynthesis?.cancel();
  playId++;player?.pause();release?.();controller?.abort();queue=Promise.resolve();
}
const synth=window.speechSynthesis;
const voices=()=>synth?.getVoices().filter(v=>v.lang.toLowerCase().startsWith(ru?"ru":"en"))||[];
function voiceChoice(){
 const list=voices();
 return list.find(v=>/svetlana|dariya|aria natural/i.test(v.name))||list.find(v=>/irina|ирина|milena|zira|samantha|катя/i.test(v.name))||list[0];
}
function speechFailure(){
 const warning=strings("Не удалось прочитать ответ. Проверьте голос Windows или выберите другой в браузере.","Could not read the reply. Check browser or system voices.");
 ui("voice-note").textContent=warning;
 ui("sample-note").textContent=warning;
}
function speakLocal(text,id){
 if(!text.trim())return;
 if(ui("voice")?.value==="system-neural"){
   queue=queue.then(async()=>{
     if(id!==playId)return;
     try{await renderVoice(text,ru?"ru":"en",()=>id===playId)}
     catch{if(id===playId){stopAudio();speechFailure()}}
   });
   return;
 }
 queue=queue.then(()=>new Promise(resolve=>{
   if(id!==playId)return resolve();
   if(!synth){speechFailure();return resolve()}
   const utter=new SpeechSynthesisUtterance(text.trim().replaceAll("₸",strings(" тенге"," tenge")));
   utter.lang=ru?"ru-RU":"en-US";
   const preferred=voices().find(v=>"system:"+v.voiceURI===ui("voice")?.value)||voiceChoice();
   if(preferred)utter.voice=preferred;
   utter.rate=1;
   const timer=setTimeout(()=>{if(id===playId){stopAudio();speechFailure()}resolve()},35000);
   release=()=>{clearTimeout(timer);resolve()};
   utter.onstart=()=>{if(id===playId)document.body.classList.add("speaking")};
   utter.onend=utter.onerror=e=>{
     clearTimeout(timer);
     if(id===playId){
       document.body.classList.remove("speaking");
       if(e.type==="error")speechFailure();
     }
     resolve();
   };
   synth.speak(utter);
 }));
}
function preview(){
 if(document.body.classList.contains("speaking")){stopAudio();return}
 stopAudio();
 ui("sample-note").textContent="";
 if(!ru||!config?.sample||ui("voice").value==="system-neural")return speakLocal(greeting(),playId);
 const id=playId;
 player=new Audio("/api/sales/sample");
 player.onplaying=()=>{if(id===playId){document.body.classList.add("speaking");ui("sample").querySelector("b").textContent="Ⅱ"}};
 player.onended=()=>{if(id===playId)stopAudio()};
 player.play().catch(()=>{if(id===playId)speakLocal(greeting(),id)});
}
ui("sample").onclick=preview;
window.addEventListener("pagehide",stopAudio);
message.addEventListener("keydown",e=>{
 if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing&&!busy){e.preventDefault();ui("sales-chat-form").requestSubmit()}
});
function usage(v){
  ui("credits").textContent=strings("Кредиты по API · ","API credits · ")+v.actual+
    (v.unknown?strings(" · резерв "," · reserved ")+(v.used-v.actual):"")+" / "+v.limit;
}
function enqueue(params,id){
  queue=queue.then(async()=>{
    if(id!==playId)return;
    controller=new AbortController();
    const result=await api("speech",{session,voice:ui("voice").value,...params},controller.signal);
    if(id!==playId)return;
    if(result.limit)usage(result);
    player=new Audio("data:"+(result.mime||"audio/mpeg")+";base64,"+result.audio);
    const finished=new Promise((resolve,reject)=>{release=resolve;player.onended=resolve;player.onerror=reject});
    await player.play();document.body.classList.add("speaking");
    await finished;document.body.classList.remove("speaking");
  }).catch(async()=>{
    if(id!==playId)return;
    stopAudio();
    ui("voice-note").textContent=strings("Озвучка недоступна. Проверьте лимит и настройки.","Speech unavailable. Check your limit and settings.");
    try{usage((await api("config")).voice)}catch{}
  });
}
document.addEventListener("keydown",e=>{if(e.key==="Escape")stopAudio()});
message.addEventListener("input",stopAudio);
function setupVoice(){
 const bar=document.createElement("div");
 bar.className="voice-tools";
 bar.innerHTML='<button id="dictate" type="button"></button><label><input type="checkbox" id="sound"> </label><select id="voice"></select><button type="button" id="listen"></button><small id="voice-note"></small>';
 ui("sales-chat-form").after(bar);
 const mic=ui("dictate"),sound=ui("sound"),voice=ui("voice"),note=ui("voice-note");
 mic.textContent=strings("Микрофон","Microphone");
 sound.parentElement.append(strings("Озвучка","Read aloud"));
 voice.setAttribute("aria-label",strings("Голос","Voice"));
 ui("listen").textContent=strings("Слушать","Listen");
 voice.add(new Option("","system"));
 function refresh(){
   voice.options[0].textContent=voiceChoice()?.name.split(" - ")[0]||strings("Голос браузера","Browser voice");
   const chosen=voice.value;
   for(const option of [...voice.options])if(option.value.startsWith("system:"))option.remove();
   for(const v of voices())if(v.voiceURI!==voiceChoice()?.voiceURI)
     voice.add(new Option(v.name.split(" - ")[0],"system:"+v.voiceURI));
   if([...voice.options].some(o=>o.value===chosen))voice.value=chosen;
 }
 refresh();synth?.addEventListener("voiceschanged",refresh);
 voice.add(new Option("Supertonic 3 · F1","system-neural"));
 if(ru&&config.piper)voice.add(new Option("Piper · RU","piper",true,true));
 if(config.voice.enabled)for(const [id,name] of Object.entries(config.voice.voices))voice.add(new Option(name+" · ElevenLabs",id));
 bar.append(ui("sample").querySelector(".bars").cloneNode(true));
 const stop=document.createElement("button");stop.type="button";stop.id="stop-audio";stop.textContent=strings("Стоп · Esc","Stop · Esc");
 stop.onclick=stopAudio;bar.append(stop);
 const counter=document.createElement("small");counter.id="credits";bar.append(counter);counter.hidden=!config.voice.enabled;usage(config.voice);
 const check=document.createElement("button"),meter=document.createElement("meter");
 check.type="button";check.id="mic-test";check.textContent=strings("Проверить микрофон","Check microphone");
 meter.hidden=true;meter.max=1;meter.value=0;bar.append(check,meter);
 check.onclick=async()=>{
   let stream,ctx;
   stopAudio();check.disabled=true;
   try{
     ctx=new AudioContext();await ctx.resume();
     stream=await navigator.mediaDevices.getUserMedia({audio:true});
     const analyser=ctx.createAnalyser();
     ctx.createMediaStreamSource(stream).connect(analyser);
     const samples=new Float32Array(analyser.fftSize);
     let peak=0;
     meter.hidden=false;note.textContent=strings("Говорите 3 секунды. Звук остаётся на устройстве.","Speak for 3 seconds. Audio stays on this device.");
     for(let i=0;i<60;i++){
       await new Promise(resolve=>setTimeout(resolve,50));
       analyser.getFloatTimeDomainData(samples);
       const level=Math.sqrt(samples.reduce((n,x)=>n+x*x,0)/samples.length);
       peak=Math.max(peak,level);meter.value=Math.min(1,level*12);
     }
     note.textContent=peak>0.001?strings("Сигнал есть","Signal detected"):strings("Нет заметного сигнала","No clear signal");
   }catch(e){
     note.textContent=strings("Проверьте устройство и разрешение браузера · ","Check device and browser permission · ")+e.name;
   }finally{
     stream?.getTracks().forEach(t=>t.stop());ctx?.close();meter.hidden=true;check.disabled=false;
   }
 };
 voice.onchange=async()=>{
   stopAudio();note.textContent="";ui("sample-note").textContent="";
   if(voice.value!=="system-neural")return;
   if(!confirm(strings("Загрузить нейросетевой голос F1 с Hugging Face и jsDelivr? Сотни МБ. Речь создаётся на устройстве. Только синтетическая речь, без имитации людей и медицинских советов. Условия OpenRAIL-M.","Download F1 from Hugging Face and jsDelivr? Hundreds of MB. Audio generated on device. Synthetic speech only, no impersonation or medical advice. OpenRAIL-M terms apply."))){
     voice.value="system";return;
   }
   note.textContent=strings("Загрузка голоса…","Loading voice…");
   try{
     await prepareVoice();
     if(voice.value==="system-neural"){sound.checked=true;note.textContent=strings("Готово · синтезированный голос F1","Ready · synthetic F1 voice")}
   }catch{
     if(voice.value==="system-neural"){voice.value="system";note.textContent=strings("Загрузка не удалась. Выбран голос браузера.","Download failed. Browser voice selected.")}
   }
 };
 sound.onchange=()=>{if(!sound.checked)stopAudio()};
 ui("listen").onclick=()=>{
   if(!voice.value.startsWith("system")){stopAudio();enqueue({greeting:!thread.querySelector(".user")},playId);return}
   if(!thread.querySelector(".user"))return preview();
   stopAudio();
   const node=thread.querySelector(".assistant:last-child")||[...thread.querySelectorAll(".assistant")].pop();
   speakLocal([...node.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(" "),playId);
 };
 mic.disabled=!Recognition;
 mic.title=Recognition?strings("Распознавание браузера","Browser dictation"):strings("Браузер не поддерживает диктовку","Dictation unsupported");
 const free=document.createElement("input");
 free.type="checkbox";free.id="auto-send";free.disabled=!Recognition;
 const autoLabel=document.createElement("label");
 autoLabel.append(free,strings(" Отправлять речь сразу"," Send speech immediately"));
 bar.append(autoLabel);
 const license=document.createElement("a");
 license.href="https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE";
 license.target="_blank";license.rel="noopener noreferrer";license.textContent="F1 · OpenRAIL-M ↗";
 bar.append(license);
 free.onchange=()=>{if(free.checked)sound.checked=true};
 let permission=false;
 mic.onclick=()=>{
   if(listener){listener.stop();return}
   stopAudio();
   if(!permission&&!confirm(strings("Распознавание может передать звук сервису браузера. Начать диктовку?","Speech recognition may send audio to the browser provider. Start dictation?")))return;
   permission=true;
   listener=new Recognition();listener.lang=ru?"ru-RU":"en-US";
   const token=session;
   listener.onresult=e=>{
     if(session!==token)return;
     message.value=e.results[0][0].transcript;
     if(free.checked&&!busy)ui("sales-chat-form").requestSubmit();
     else message.focus();
   };
   listener.onerror=()=>{note.textContent=strings("Диктовка недоступна. Введите текст.","Dictation unavailable. Please type.")};
   listener.onend=()=>{document.body.classList.remove("listening");listener=null;mic.textContent=strings("Микрофон","Microphone")};
   mic.textContent=strings("Остановить","Stop");document.body.classList.add("listening");listener.start();
 };
 if(config.mode==="demo"&&!standalone&&["localhost","127.0.0.1"].includes(location.hostname)){
   const link=document.createElement("a");link.href="/clients.html";link.textContent=strings("Панель демо-заявок","Demo dashboard");
   document.querySelector(".sales-controls").append(link);
 }
}

try {
  try{
    config=await api("config",undefined,AbortSignal.timeout(6000));
  }catch(e){
    if(sessionStorage.getItem("sales-live")==="pilot")throw e;
    standalone=await import("./public-demo.js");
    config=standalone.config;
  }
  if(config.mode==="pilot")sessionStorage.setItem("sales-live","pilot");
  setupVoice();
  const demo = config.mode === "demo";
  ui("sales-contact-fields").hidden = demo;
  ui("sales-name").required = !demo;
  ui("sales-contact").required = !demo;
  ui("sales-disclosure").textContent = demo
    ? strings("Демо-каталог и локальная модель. История очищается после суток без активности. Не вводите личные или медицинские данные.", "Sample catalogue and local model. Chat is cleared after a day of inactivity. Keep personal and medical data out of chat.")
    : strings("ИИ отвечает по каталогу. Не вводите контактные, платёжные или медицинские данные в чат.", "AI replies using the catalogue. Keep contact, payment or medical information out of chat.");
  ui("sales-consent-text").textContent = demo
    ? strings("Согласен создать тестовую заявку с demo@example.test. Данные сохранятся локально.", "I agree to create a sample request using demo@example.test. It stays local.")
    : strings("Я согласен передать имя, контакт и резюме заявки компании " + config.business + " через Telegram для ответа на заявку. Локальная копия удаляется после " + config.days + " дней без активности.", "I agree to share my name, contact details and request summary with " + config.business + " via Telegram so they can respond. The local copy is cleared after " + config.days + " days of inactivity.");
  if (!demo) {
    ui("sales-show-lead").textContent = strings("Попросить связаться со мной", "Request a callback");
    ui("sales-submit").textContent = strings("Отправить заявку", "Submit request");
  }
  if(standalone){
    const enhance=document.createElement("button");
    enhance.type="button";enhance.id="device-model";
    enhance.textContent=strings("Подключить Qwen на устройстве","Load Qwen on this device");
    enhance.onclick=async()=>{
      if(!confirm(strings("Скачать модель с Hugging Face и jsDelivr? Потребуется несколько сотен МБ и свободная память. Текст обрабатывается на устройстве.","Download from Hugging Face and jsDelivr? Requires several hundred MB and free memory. Text is processed locally.")))return;
      enhance.disabled=true;enhance.textContent=strings("Модель загружается…","Loading model…");
      try{
        await standalone.enableModel();
        enhance.textContent=strings("Qwen подключена","Qwen ready");ready();
      }catch{
        enhance.disabled=false;
        enhance.textContent=strings("Повторить загрузку Qwen","Retry Qwen download");
      }
    };
    document.querySelector(".sales-controls").append(enhance);
    ui("sales-disclosure").textContent=strings("Демо в браузере. Подбор по каталогу без подключения к Ollama. История и тестовая заявка остаются в этой вкладке. Не вводите личные данные.","Browser demo. Catalogue matching without Ollama. History and sample requests stay in this tab. Keep personal details out of chat.");
  }
  const saved = sessionStorage.getItem(activeKey());
  await selectIndustry(config.industries.includes(saved) ? saved : config.industries[0]);
} catch (error) {
  report(error);
}
