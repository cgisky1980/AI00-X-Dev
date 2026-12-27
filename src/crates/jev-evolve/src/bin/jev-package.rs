use jev_evolve::distribution::{pack, Plan};
use std::{env, fs, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().collect();
    match args.as_slice() {
        [_, action, models, out, version] if action == "pack" => {
            println!("{}",pack(Path::new(models),Path::new(out),version)?);
        }
        [_, action, models, dir, rest @ ..] if action == "check" || action == "install" => {
            let dir=Path::new(dir);
            let models=Path::new(models);
            let plan=Plan::check(models,&fs::read(dir.join("jev-manifest.json"))?,&fs::read_to_string(dir.join("jev-manifest.json.sig"))?)?;
            if action=="check" {
                println!("{}",plan.summary());
            } else {
                let [engine,id]=rest else {return Err("expected engine path and checked plan id".into())};
                if id!=&plan.id {return Err("plan changed".into())}
                println!("{}",plan.install(models,dir,Path::new(engine))?);
            }
        }
        [_,action,models] if action=="rollback" => println!("{}",jev_evolve::rollback_previous(Path::new(models))?),
        _=>return Err("jev-package pack MODELS OUTPUT VERSION | check MODELS DIR | install MODELS DIR ENGINE PLAN_ID | rollback MODELS".into())
    }
    Ok(())
}
