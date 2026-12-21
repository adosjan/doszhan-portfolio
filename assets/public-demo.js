/* Self-contained sample. No identity fields or network requests for user text. */
const [catalog,examples]=await Promise.all(["demo-catalog","examples"].map(async name=>{
  const res=await fetch("/assets/"+name+".json");
  if(!res.ok)throw Error("offline");
  return res.json();
}));
const grams=s=>new Set(Array.from(s.toLowerCase().replaceAll("ё","е").matchAll(/(?=([а-яa-z0-9]{3}))/g),m=>m[1]));
const vectors=Object.fromEntries(Object.entries(examples).map(([k,s])=>[k,grams(s)]));
const weights=new Map();
for(const vec of Object.values(vectors))for(const t of vec)weights.set(t,(weights.get(t)||0)+1);
function score(item,query){
  let sum=0;
  for(const t of query)if(vectors[item.id]?.has(t))sum+=1+Math.log(13/(1+weights.get(t)));
  return sum;
}
function budgetOf(q){
  const m=q.match(/(\d+(?:[ ,.]\d+)*)(?:\s*)(млн|миллион|million|тыс|thousand|k\b|₸|тенге|kzt)/i);
  if(!m)return null;
  const n=Number(m[1].replace(/ |,(?=\d{3})/g,"").replace(",","."))*(/^(м|m)/i.test(m[2])?1e6:/^(т[ы]|th|k$)/i.test(m[2])?1e3:1);
  return Number.isSafeInteger(n)&&n>0?n:null;
}
const contact=/[\w.+-]+@[\w.-]+|\+?(?:\d[\s().-]*){10,}/;
let generator;
export async function enableModel(){
  const {pipeline,env}=await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0-next.1");
  env.allowLocalModels=false;
  env.backends.onnx.wasm.numThreads=1;
  generator=await pipeline("text-generation","onnx-community/Qwen2.5-0.5B-Instruct",{dtype:"q4",device:"wasm"});
  config.model="Qwen 2.5 · 0.5B";
}
async function respond(s,text){
  const ru=s.language==="ru", tr=(a,b)=>ru?a:b;
  const has=re=>re.test(text.toLowerCase());
  const asks={
    auto:tr("Сколько человек обычно едет с вами и по каким дорогам?","How many people travel with you and on what roads?"),
    shop:tr("Для кого выбираете подарок? Расскажите об увлечениях.","Who is it for? What do they enjoy?"),
    dental:tr("Вас интересует консультация, гигиена или ортодонт?","Would you like a consultation, cleaning or orthodontic appointment?"),
    realty:tr("Ищете жильё в аренду или хотите купить квартиру? В каком городе?","Are you looking to rent or buy? Which city?")
  };
  const prev=s.turns.at(-1);
  const cheaper=has(/дешев|дорого|cheaper|expensive|less expensive/);
  const rent=has(/снять|аренд|rent|астан|astana/);
  const compare=has(/сравни|чем отлич|почему|compare|difference|why/);
  const human=has(/скидк|гаранти|достав|в наличии|менеджер|перезвон|оператор|запис|врач|лечен|болит|discount|warranty|deliver|in stock|human|manager|callback|pain|diagnos|treat|appointment/);
  const down=s.industry==="auto"&&has(/взнос|аванс|down payment/);
  const value=budgetOf(text);
  if(value&&!down)s.limit=value;
  s.budget=s.limit?s.limit.toLocaleString("ru-RU")+" ₸":"";
  if(!cheaper&&!human&&!has(/^(привет|здравствуйте|hello|hi)\b/))s.need=text.slice(0,150);
  const query=grams(text);
  const pool=catalog[s.industry].filter(v=>(!s.limit||v.price<=s.limit)&&
    (s.industry!=="realty"||(v.id==="rent")===rent)&&(!cheaper||!prev?.items.length||v.price<prev.items[0].price));
  pool.sort((a,b)=>cheaper||compare?a.price-b.price:score(b,query)-score(a,query)||a.price-b.price);
  let selected=[],reply,source="retrieval";
  if(generator&&!human&&!compare&&!cheaper&&!down&&pool.length>1){
    const catalogText=pool.map((v,i)=>i+" "+v[s.language]+" "+v["detail_"+s.language]).join("\n");
    try{
      const answer=await generator([
        {role:"system",content:"Select the best matching item. Reply only with its number or ? if unclear.\n"+catalogText},
        {role:"user",content:(prev?.question||"").slice(0,120)+"\n"+text.slice(0,400)}
      ],{max_new_tokens:4,do_sample:false,return_full_text:false});
      const raw=answer[0].generated_text;
      const value=(typeof raw==="string"?raw:raw.at(-1).content).trim();
      if(/^\d$/.test(value)&&pool[Number(value)]){
        pool.unshift(...pool.splice(Number(value),1));
        source="ollama";
      }
    }catch{generator=null;config.model="TF-IDF"}
  }
  if(human)reply=tr("Это уточнит сотрудник. Под чатом можно посмотреть пример заявки на обратную связь.","A specialist can confirm that. Try the sample callback request below.");
  else if(!pool.length)reply=tr("В этих пределах вариантов нет. Какой бюджет можно рассмотреть?","No matching offer in this range. What budget could work?");
  else if(has(/(^|\s)(не хочу|не нужен|без |without |except )/))reply=asks[s.industry];
  else if(s.industry==="realty"&&has(/спальн.*гостин|гостин.*спальн|separate bedroom/)&&pool.some(v=>v.id==="two")){
    selected=pool.filter(v=>v.id==="two");
    reply=tr("Можно рассмотреть двухкомнатную квартиру. Планировку уточнит агент.","Consider the two-room apartment. An agent can confirm the layout.");
  }
  else if(source==="retrieval"&&!cheaper&&!compare&&!down&&!value&&score(pool[0],query)<6&&!has(/варианты|каталог|услуги|options|catalog|services/))reply=asks[s.industry];
  else{
    selected=pool.slice(0,compare||has(/варианты|услуги|options|services/)?2:1);
    reply=selected.map(v=>v[ru?"ru":"en"]+" — "+v.price.toLocaleString("ru-RU")+" ₸. "+v["detail_"+s.language]).join(" ");
    if(down&&value)reply+=" "+tr("Остаток без процентов — ","Balance before interest — ")+Math.max(0,selected[0].price-value).toLocaleString("ru-RU")+" ₸.";
    reply+=" "+(s.limit||prev?tr("Хотите посмотреть, как оформляется заявка?","Would you like to try the request form?"):tr("Какой бюджет вам подходит?","What budget works for you?"));
  }
  return {question:text,reply,source,need:s.need,budget:s.budget,
    items:selected.map(v=>({name:v[s.language],detail:v["detail_"+s.language],price:v.price}))};
}
const key=id=>"sample.v1."+id;
export const config={mode:"demo",available:true,model:"TF-IDF",industries:Object.keys(catalog),voice:{enabled:false,voices:{},actual:0,limit:0},standalone:true};
export async function call(action,data){
  if(action==="session"){
    const id=crypto.randomUUID();
    sessionStorage.setItem(key(id),JSON.stringify({industry:data.industry,language:data.language,turns:[],need:"",budget:"",expires:Date.now()+86400000}));
    return {session:id};
  }
  const id=key(data.session);
  const s=JSON.parse(sessionStorage.getItem(id));
  if(!s||s.expires<Date.now()){sessionStorage.removeItem(id);throw Error("unknown_session")}
  if(action==="history")return s;
  if(action==="lead"){
    if(data.consent!==true)throw Error("consent_required");
    if(!s.turns.length)throw Error("conversation_required");
    s.lead??={id:crypto.randomUUID().slice(0,8),status:"demo"};
    sessionStorage.setItem(id,JSON.stringify(s));
    return {lead:s.lead};
  }
  if(action!=="chat"||!data.text.trim()||data.text.length>1200)throw Error("invalid_message");
  if(contact.test(data.text))throw Error("contact_in_chat");
  if(s.turns.length>=24)throw Error("session_limit");
  const turn=await respond(s,data.text);
  s.turns.push(turn);
  sessionStorage.setItem(id,JSON.stringify(s));
  return new Response(JSON.stringify({text:turn.reply})+"\n"+JSON.stringify({turn})+"\n");
}
