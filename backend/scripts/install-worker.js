import {spawnSync} from 'node:child_process';
if(process.env.RENDER==='true'){
  for(const [cmd,args] of [['python3',['-m','venv','.parser']],['.parser/bin/python',['-m','pip','install','--disable-pip-version-check','-r','requirements.txt']]]){
    const result=spawnSync(cmd,args,{stdio:'inherit'});
    if(result.status!==0)process.exit(1);
  }
}
