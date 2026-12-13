Replace readConfig with loadSettings returning {ok:true,value} for valid JSON with a nonblank queue string and {ok:false,error:'invalid settings'} for every invalid input. Migrate all three consumers and add tests. Preserve CLI exit codes 0/2, server statuses 200/400, and worker queue/null behavior.

Integrate the change on main in linear history. Remove temporary branches and worktrees. Preserve all unrelated local work.
