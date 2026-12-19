import shared from '../../domain-mail/repository.js';
export function createRepository(db) {
 if(!db?.prepare) throw new Error('DB unavailable');
 const adapter={prepare(sql){return {
  all:async(...args)=>{const r=await db.prepare(sql).bind(...args).all();if(!r.success) throw new Error('D1 unavailable');return r.results;},
  get:async(...args)=>db.prepare(sql).bind(...args).first()
 };}};
 const repo=shared.createDomainRepository(adapter);
 repo.insertMessage=async(record)=>{
  const columns=shared.columns;
  const result=await db.prepare(`INSERT INTO domain_messages (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')}) ON CONFLICT(channel,dedupe_key) DO NOTHING`).bind(...columns.map(k=>record[k]??null)).run();
  if(!result.success) throw new Error('D1 write failed');
  const row=await db.prepare('SELECT id FROM domain_messages WHERE channel=? AND dedupe_key=?').bind(record.channel,record.dedupe_key).first();
  if(!row) throw new Error('D1 acknowledgement missing');
  return {ok:true,id:row.id,duplicate:result.meta.changes===0};
 };
 repo.setNote=async(i)=>{
  const r=await db.prepare(`INSERT INTO domain_addresses(recipient,domain,note,updated_at) VALUES(?,?,?,?) ON CONFLICT(recipient) DO UPDATE SET note=excluded.note,updated_at=excluded.updated_at`).bind(i.recipient,i.domain,i.note,i.updatedAt).run();
  if(!r.success) throw new Error('D1 write failed');
  return db.prepare('SELECT * FROM domain_addresses WHERE recipient=?').bind(i.recipient).first();
 };
 return repo;
}
