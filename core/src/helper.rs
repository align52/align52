use crate::{
    calls::Cx,
    effects, secrets,
    store::{self, Tx},
};
use align52_proto::*;
pub fn choices(tx: &Tx) -> store::Result<ModelChoices> {
    Ok(match tx.pref(PrefKey::ModelChoices)?.map(|p| p.value) {
        Some(PrefValue::ModelChoices(Some(c))) => c,
        _ => ModelChoices {
            agents_model: None,
            disabled_agents: vec![],
        },
    })
}

pub fn settings(cx: &mut Cx, args: SettingsValues<ModelChoices>) -> Result<ModelSettings, Error> {
    if let Some(value) = args.set {
        if value
            .agents_model
            .iter()
            .any(|m| !secrets::plain(m) || m.len() > 200 || m.starts_with('-'))
            || json_len(&value) > MAX_LINE
        {
            return Err(Error::new(
                Code::Invalid,
                "The model choices contain an invalid name or exceed the size limit.",
            ));
        }
        effects::write(cx.core, |tx| {
            tx.put_pref(&PrefValue::ModelChoices(Some(value)))
                .map_err(effects::stored)
        })?;
    }
    effects::read(cx.core, |tx| {
        Ok(ModelSettings {
            choices: choices(tx)?,
            chatgpt: match tx.pref(PrefKey::Chatgpt)?.map(|p| p.value) {
                Some(PrefValue::Chatgpt(c)) => c,
                _ => None,
            },
            local: match tx.pref(PrefKey::OwnModel)?.map(|p| p.value) {
                Some(PrefValue::OwnModel(c)) => c,
                _ => None,
            },
        })
    })
}
