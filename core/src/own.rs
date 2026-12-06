//! “Settings › Models”: an OpenAI-compatible server on this computer or its private network.
//! The address and model are preferences. The credential store holds the key for that address.
//! Helper requests carry one job and its filtered input. A redirect never forwards the key.

use std::sync::Arc;
use std::sync::mpsc::{self};
use std::time::Duration;

use align52_proto::call::{self, Call, Code, Error};
use align52_proto::{
    Control, Empty, ListModels, Models, OwnModel, PrefKey, PrefValue, SetOwnModel,
};
use serde_json::Value;

use crate::calls::Cx;
use crate::http::{self, Body, Request};
use crate::secrets::{self, Vault};
use crate::store::{self, Tx};
use crate::{chatgpt, effects, speech};

/// The own model's id where an agreement and a thought's `route` name who
/// placed.
pub const ID: &str = "own";
/// Longest a look at a server's list of models takes.
const LIST: Duration = Duration::from_secs(5);
/// Most models of a server's list that are kept.
const MODELS: usize = 200;
/// Longest a model's name is.
const NAME: usize = 200;
/// Who a failed call says it could not reach.
const WHO: &str = "the server";

/// The saved local connection and the presence of a key in the credential store.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Connection {
    pub address: String,
    pub model: String,
    pub keyed: bool,
}

/// The own model that is set up, if any.
pub fn connection(tx: &Tx) -> store::Result<Option<Connection>> {
    let Some(PrefValue::OwnModel(Some(own))) = tx.pref(PrefKey::OwnModel)?.map(|p| p.value) else {
        return Ok(None);
    };
    let keys = tx.pref(PrefKey::Keys)?.map(|p| p.value);
    let keyed = matches!(keys, Some(PrefValue::Keys(keys)) if keys.contains(&own.address));
    Ok(Some(Connection {
        address: own.address,
        model: own.model,
        keyed,
    }))
}

/// Who keeps a key at an address: a speech service, and the own model.
pub struct Keepers {
    pub speech: bool,
    pub own: bool,
}

/// Who keeps `address` and a key there (`keys`): the key stays while either does.
pub fn keepers(tx: &Tx, address: &str) -> store::Result<Keepers> {
    let speech = tx.pref(PrefKey::SpeechBy)?.map(|p| p.value);
    let speech = matches!(speech, Some(PrefValue::SpeechBy(Some(by))) if by.server == address);
    let own = connection(tx)?.is_some_and(|p| p.address == address);
    Ok(Keepers { speech, own })
}

/// What a placing costs the person: nothing more where the model is on this
/// machine or a private network, what the provider bills where it is not.
pub fn pays(address: &str) -> align52_proto::Pays {
    match speech::server(address) {
        Ok(reach) if reach.here || reach.near => align52_proto::Pays::Plan,
        _ => align52_proto::Pays::Billed,
    }
}

/// A connection belongs to the helper in “Settings › Models”. Each event makes one request.
#[derive(Clone)]
pub struct Own {
    pub(crate) vault: Arc<dyn Vault>,
}
impl Default for Own {
    fn default() -> Self {
        Self {
            vault: secrets::vault(),
        }
    }
}
impl Own {
    pub fn key(&self, to: &Connection) -> Result<Option<String>, String> {
        if !to.keyed {
            return Ok(None);
        }
        self.vault
            .get(&to.address)?
            .map(Some)
            .ok_or_else(|| "The local server key is missing.".into())
    }
}

/// “Settings › Models”: a local endpoint must be on this machine or its private network.
fn reached(address: &str) -> Result<speech::Reach, String> {
    let reach = speech::server(address)?;
    match reach.here || reach.near {
        true => Ok(reach),
        false => {
            Err("The local model server must be on this computer or its private network.".into())
        }
    }
}

/// `own_model.set`: the model at an address is the one placing asks, ChatGPT's
/// row beside it. A key is kept for the address; a changed address drops the
/// key of the old one.
pub fn save(cx: &mut Cx, args: SetOwnModel) -> Option<Control> {
    let SetOwnModel {
        address,
        model,
        key,
    } = args;
    let (link, id) = (cx.link.clone(), cx.id);
    let invalid = |why: &str| {
        Some(call::OwnModelSet::reply(
            id,
            Err(Error::new(Code::Invalid, why)),
        ))
    };
    let reach = match reached(&address) {
        Ok(reach) => reach,
        Err(why) => return invalid(&why),
    };
    if !(secrets::plain(&model) && model.len() <= NAME) {
        return invalid(
            "a model's name is 1 to 200 printable characters, none a space, a quote or a backslash",
        );
    }
    let key = key.filter(|key| !key.is_empty());
    if let Some(key) = &key {
        if !reach.keeps() {
            return invalid("a key is only sent over https or to this machine");
        }
        if !secrets::plain(key) {
            return invalid(
                "a key is 1 to 512 printable characters, none a space, a quote or a backslash",
            );
        }
    }
    let known = effects::read(cx.core, |tx| {
        let before = connection(tx)?;
        let speaks = match &before {
            Some(p) => keepers(tx, &p.address)?.speech,
            None => false,
        };
        Ok((before, speaks))
    });
    let (before, speaks) = match known {
        Ok(known) => known,
        Err(e) => return Some(call::OwnModelSet::reply(id, Err(e))),
    };
    // The key of the address it was for goes with that address, unless a speech service
    // is at that very address.
    let dropped = before
        .clone()
        .filter(|p| p.address != address && p.keyed && !speaks);
    let (vault, own) = (cx.core.own.vault.clone(), (address.clone(), model));
    let work = {
        let (address, key, dropped) = (address.clone(), key.clone(), dropped.clone());
        move || -> Result<(), String> {
            if let Some(key) = &key {
                vault.set(&address, key)?;
            }
            dropped.map_or(Ok(()), |p| vault.remove(&p.address))
        }
    };
    crate::calls::aside(cx.core, work, move |core, done| {
        let lost = || Err("the credential store ended without an answer".to_owned());
        let (address, model) = own;
        let result = (done.unwrap_or_else(lost))
            .map_err(|e| Error::new(Code::Failed, chatgpt::strike(&e, key.as_deref())))
            .and_then(|()| {
                effects::write(core, |tx| {
                    let own = PrefValue::OwnModel(Some(OwnModel {
                        address: address.clone(),
                        model: model.clone(),
                    }));
                    let put = tx.put_pref(&own);
                    put.map_err(effects::stored)
                })
            })
            .and_then(|()| match &dropped {
                Some(p) => speech::listed(core, &p.address, false),
                None => Ok(()),
            })
            .and_then(|()| match key {
                Some(_) => speech::listed(core, &address, true),
                None => Ok(()),
            });
        link.send(&call::OwnModelSet::reply(id, result));
    });
    None
}

/// `own_model.remove`: no own model is set up; its row leaves the agreement,
/// and its key the credential store, unless a speech service keeps that
/// address and its key.
pub fn remove(cx: &mut Cx, _: Empty) -> Option<Control> {
    let (link, id) = (cx.link.clone(), cx.id);
    let known = effects::read(cx.core, |tx| {
        let before = connection(tx)?;
        let speaks = match &before {
            Some(p) => keepers(tx, &p.address)?.speech,
            None => false,
        };
        Ok((before, speaks))
    });
    let (before, speaks) = match known {
        Ok(known) => known,
        Err(e) => return Some(call::OwnModelRemove::reply(id, Err(e))),
    };
    let keyed = before.filter(|p| p.keyed && !speaks);
    let vault = cx.core.own.vault.clone();
    let unkeyed = keyed.clone();
    let work = move || unkeyed.map_or(Ok(()), |p| vault.remove(&p.address));
    crate::calls::aside(cx.core, work, move |core, done| {
        let lost = || Err("the credential store ended without an answer".to_owned());
        let result = (done.unwrap_or_else(lost))
            .map_err(|e| Error::new(Code::Failed, e))
            .and_then(|()| {
                effects::write(core, |tx| {
                    let none = PrefValue::OwnModel(None);
                    let put = tx.put_pref(&none);
                    put.map_err(effects::stored)
                })
            })
            .and_then(|()| match &keyed {
                Some(p) => speech::listed(core, &p.address, false),
                None => Ok(()),
            });
        link.send(&call::OwnModelRemove::reply(id, result));
    });
    None
}

/// `own_model.list`: the models the server at an address lists, for the
/// chooser, asked with no key: the address may be half typed. A server that
/// does not answer is an error the page may ignore: that is how one on this
/// machine is found, or not.
pub fn list(cx: &mut Cx, args: ListModels) -> Option<Control> {
    let (link, id) = (cx.link.clone(), cx.id);
    if let Err(why) = reached(&args.address) {
        let invalid = Error::new(Code::Invalid, why);
        return Some(call::OwnModelList::reply(id, Err(invalid)));
    }
    crate::calls::aside(
        cx.core,
        move || models(&args.address),
        move |_, done| {
            let lost = || Err("it ended without an answer".to_owned());
            let result = (done.unwrap_or_else(lost))
                .map(|models| Models { models })
                .map_err(|e| Error::new(Code::Failed, e));
            link.send(&call::OwnModelList::reply(id, result));
        },
    );
    None
}

/// The names of the models a server lists (`GET {address}/models`).
fn models(address: &str) -> Result<Vec<String>, String> {
    let url = format!("{address}/models");
    let get = Request {
        url: &url,
        key: None,
        body: Body::None,
        limit: LIST,
    };
    let answer = http::send(&get, mpsc::channel()).map_err(|e| chatgpt::failed(e, WHO))?;
    let body: Value = serde_json::from_slice(&answer.body).unwrap_or_default();
    if answer.status != 200 {
        return Err(format!(
            "the server did not list its models ({})",
            chatgpt::said(&body, answer.status, None)
        ));
    }
    let listed = (body["data"].as_array())
        .ok_or("the server's list of models is not in the form a list of models has")?;
    let name = |m: &Value| {
        m["id"]
            .as_str()
            .filter(|n| secrets::plain(n) && n.len() <= NAME)
            .map(str::to_owned)
    };
    Ok(listed.iter().filter_map(name).take(MODELS).collect())
}
