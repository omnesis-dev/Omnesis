// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DesktopRuntimeFixture } from "./desktop-runtime-fixture.js";

const gatewayModule = (name: string) =>
  new URL(`../../../gateway/src/${name}.ts`, import.meta.url).href;

/** Populate actual protected stores while their owning runtime is stopped. */
export async function seedRestoreHistory(source: DesktopRuntimeFixture, sourceId: string) {
  await source.script(`
    const {join}=await import('node:path');
    const {readStorageKey,writeSecretTextFile,GATEWAY_ANALYTICS_STORE_FILE}=await import('@omnesis/core');
    const {openEncryptedSqlite}=await import(${JSON.stringify(gatewayModule("sqlite-encryption"))});
    const {AnalyticsDb}=await import(${JSON.stringify(gatewayModule("analytics-db"))});
    const {initializeRestoredWatchSchema}=await import(${JSON.stringify(gatewayModule("restore/auxiliary-watch"))});
    const {FsConversationStore}=await import(${JSON.stringify(gatewayModule("agent/conversation-store"))});
    const options={configDir:profile.configDir,service:profile.secretService,backend:'macos-keychain'};
    const keys={};
    for(const name of ['main-db','analytics-db','watch2-db']){
      keys[name]=await readStorageKey(name,options);
      if(!keys[name])throw new Error('The fixture storage key is unavailable');
    }
    const main=openEncryptedSqlite(join(profile.configDir,'omnesis.db'),{key:keys['main-db'],migratePlaintext:false});
    try{
      main.prepare("INSERT INTO recording_sessions(id,started_at,last_activity_at,created_at) VALUES('restore-recording','2026-01-01','2026-01-01','2026-01-01')").run();
      main.prepare("INSERT INTO recording_chunks(session_id,seq,started_at,duration_ms,audio,status,next_attempt_at,received_at) VALUES('restore-recording',0,'2026-01-01',1000,?,'pending','2099-01-01',?)").run(Buffer.from('Invented recording bytes'),new Date().toISOString());
    }finally{main.close();}
    const watch=initializeRestoredWatchSchema(join(profile.configDir,'watch.db'),keys['watch2-db']);
    try{
      watch.prepare("INSERT INTO watch_defs(id,name,status,dsl_json,added_at) VALUES('restore-watch','Fictional archive watch','active','{}','2026-01-01')").run();
      watch.prepare("INSERT INTO watch_state(watch_id,active) VALUES('restore-watch',1)").run();
      watch.prepare("INSERT INTO timers(watch_id,node_id,key_hash,instance,kind,key_json,due_at_ms) VALUES('restore-watch','node','key',0,'invented','{}',1)").run();
    }finally{watch.close();}
    const analytics=new AnalyticsDb(join(profile.configDir,GATEWAY_ANALYTICS_STORE_FILE),{
      encryptionKeyHex:keys['analytics-db'].toString('hex'),maxPoolSize:1,threads:1
    });
    await analytics.open();
    try{
      await analytics.ensureTable({tableName:'restore_samples',displayName:'Fictional archive samples',description:'Invented restore samples',columns:[
        {name:'id',type:'VARCHAR',description:'Invented sample id'},{name:'amount',type:'DOUBLE',description:'Invented sample value'}
      ],primaryKey:['id']},${JSON.stringify(sourceId)});
      await analytics.insertRecords('restore_samples',[{id:'archive-sample',amount:42.5}],['id']);
    }finally{await analytics.close();}
    const history=new FsConversationStore(join(profile.configDir,'conversations'),undefined,undefined,options);
    try{await history.save({id:'restore_history',callerId:'invented-caller',backend:'invented-backend',model:'invented-model',
      title:'Fictional archived chat',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',pinned:false,
      messages:[{role:'user',parts:[{kind:'text',text:'Invented restored chat marker.'}]}]});
    }finally{await history.close();}
    await writeSecretTextFile(join(profile.configDir,'OMNESIS.md'),'Invented restored memory marker.',options);
    for(const key of Object.values(keys))key.fill(0);
  `);
}

/** Read paused work directly only after shutdown; normal data reads use HTTP in the suite. */
export async function restoredWorkState(target: DesktopRuntimeFixture, finishRecording = false) {
  return JSON.parse(
    await target.script(`
    const {join}=await import('node:path');
    const {readStorageKey}=await import('@omnesis/core');
    const {openEncryptedSqlite}=await import(${JSON.stringify(gatewayModule("sqlite-encryption"))});
    const options={configDir:profile.configDir,service:profile.secretService,backend:'macos-keychain'};
    const key=await readStorageKey('watch2-db',options);
    const watch=openEncryptedSqlite(join(profile.configDir,'watch.db'),{key,migratePlaintext:false});
    let result;
    try{result={definition:watch.prepare("SELECT status FROM watch_defs WHERE id='restore-watch'").pluck().get(),
      active:watch.prepare("SELECT active FROM watch_state WHERE watch_id='restore-watch'").pluck().get(),
      timers:watch.prepare('SELECT count(*) FROM timers').pluck().get()};
    }finally{watch.close();key.fill(0);}
    if(${JSON.stringify(finishRecording)}){
      const mainKey=await readStorageKey('main-db',options);
      const main=openEncryptedSqlite(join(profile.configDir,'omnesis.db'),{key:mainKey,migratePlaintext:false});
      try{
        const audio=main.prepare("SELECT audio FROM recording_chunks WHERE session_id='restore-recording' AND seq=0").pluck().get();
        result.recordingAudioIntact=Buffer.isBuffer(audio)&&audio.equals(Buffer.from('Invented recording bytes'));
        main.prepare("UPDATE recording_chunks SET status='transcribed',text='Invented completed transcript' WHERE session_id='restore-recording'").run();
      }
      finally{main.close();mainKey.fill(0);}
    }
    process.stdout.write(JSON.stringify(result));
  `),
  );
}
