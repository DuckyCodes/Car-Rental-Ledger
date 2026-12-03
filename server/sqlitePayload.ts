export type SqliteColumn = { name:string; type:string; notnull:number; dflt_value:unknown };

/** Convert and validate scalar API fields before using named SQLite bindings. */
export function normalizeSqlitePayload(table:string,input:unknown,schema:SqliteColumn[],endpoint:string,diagnostic=(row:Record<string,unknown>)=>console.warn(JSON.stringify(row)),preserveSystemColumns=false){
  if(!input||typeof input!=='object'||Array.isArray(input)){
    diagnostic({event:'sqlite_payload_rejected',table,endpoint,field:'$body',valueType:input===null?'null':Array.isArray(input)?'array':typeof input,isNull:input===null,isArray:Array.isArray(input),isObject:input!==null&&typeof input==='object'});
    throw new Error(`${endpoint}: request body must be an object`);
  }
  const source=input as Record<string,unknown>;
  const systemColumns=preserveSystemColumns?[]:['identification','created_at','updated_at','deleted_at'];
  const columns=new Map(schema.filter(column=>!systemColumns.includes(column.name)).map(column=>[column.name,column]));
  const out:Record<string,unknown>={};
  for(const [field,value] of Object.entries(source)){
    const column=columns.get(field);
    const valueType=value===null?'null':Array.isArray(value)?'array':typeof value;
    const reject=(message:string):never=>{diagnostic({event:'sqlite_payload_rejected',table,endpoint,field,valueType,isNull:value===null,isArray:Array.isArray(value),isObject:value!==null&&typeof value==='object'});throw new Error(`${endpoint}: ${message}`);};
    if(!column){reject(`unsupported field "${field}"`);continue;}
    if(value!==null&&typeof value==='object') reject(`field "${field}" must be a scalar value; received ${valueType}`);
    if(value===undefined) reject(`field "${field}" is missing a value`);
    if(value===null){if(column.notnull) reject(`field "${field}" cannot be null`);out[field]=null;continue;}
    if(/INT|REAL|NUM|FLOA|DOUB/i.test(column.type)){
      if(typeof value==='boolean'){out[field]=value?1:0;continue;}
      if(typeof value!=='number'&&typeof value!=='string') reject(`field "${field}" must be numeric`);
      const number=typeof value==='string'&&value.trim()===''?(column.notnull?0:null):Number(value);
      if(number===null){if(column.notnull) reject(`field "${field}" must be numeric`);out[field]=null;continue;}
      if(!Number.isFinite(number)) reject(`field "${field}" must be a finite number`);
      if(/INT/i.test(column.type)&&!Number.isSafeInteger(number)) reject(`field "${field}" must be a whole number`);
      out[field]=number;continue;
    }
    if(typeof value!=='string'&&typeof value!=='number'&&typeof value!=='boolean') reject(`field "${field}" has an unsupported type`);
    out[field]=String(value);
  }
  return out;
}

export function prepareSqliteUpdate(table:string,urlIdValue:unknown,input:unknown,schema:SqliteColumn[],endpoint:string){
  const identification=typeof urlIdValue==='number'?urlIdValue:Number(urlIdValue);
  if(!Number.isSafeInteger(identification)||identification<=0) throw new Error(`${endpoint}: record ID must be a positive safe integer`);
  if(!input||typeof input!=='object'||Array.isArray(input)) throw new Error(`${endpoint}: request body must be an object`);
  const source=input as Record<string,unknown>;
  if(Object.prototype.hasOwnProperty.call(source,'identification')){
    const bodyId=typeof source.identification==='number'?source.identification:Number(source.identification);
    if(!Number.isSafeInteger(bodyId)||bodyId<=0||bodyId!==identification) throw new Error(`${endpoint}: body identification must match the URL record ID`);
  }
  const editable={...source};
  delete editable.identification;
  delete editable.created_at;
  delete editable.updated_at;
  delete editable.deleted_at;
  const body=normalizeSqlitePayload(table,editable,schema,endpoint);
  return {identification,body,columns:Object.keys(body)};
}
