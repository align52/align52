//! The outer transport for a remote proxy. The inner core protocol is opaque.
use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

pub const VERSION: u8 = 1;
pub const MAX_PAYLOAD: usize = 64 * 1024;
pub const MAX_CHANNELS: usize = 32;
/// Credits count complete Data frames, independent in each direction.
pub const WINDOW: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum Kind {
    Open = 1,
    Data = 2,
    Close = 3,
    PortDial = 4,
    Control = 5,
    Ack = 6,
}

pub struct Frame {
    pub channel: u32,
    pub kind: Kind,
    pub payload: Vec<u8>,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid mux frame")
}

impl Frame {
    fn check(channel: u32, kind: Kind, len: usize) -> io::Result<()> {
        let control = matches!(kind, Kind::Control | Kind::PortDial);
        let empty = matches!(kind, Kind::Open | Kind::Close | Kind::Ack);
        if control != (channel == 0) || len > MAX_PAYLOAD || empty != (len == 0) {
            return Err(invalid());
        }
        Ok(())
    }

    /// EOF between frames is clean. EOF anywhere inside one is truncation.
    pub fn read(mut from: impl Read) -> io::Result<Option<Self>> {
        let mut header = [0; 9];
        match from.read_exact(&mut header[..1]) {
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            result => result?,
        }
        from.read_exact(&mut header[1..])?;
        let channel = u32::from_be_bytes(header[..4].try_into().unwrap());
        let kind = match header[4] {
            1 => Kind::Open,
            2 => Kind::Data,
            3 => Kind::Close,
            4 => Kind::PortDial,
            5 => Kind::Control,
            6 => Kind::Ack,
            _ => return Err(invalid()),
        };
        let len = u32::from_be_bytes(header[5..].try_into().unwrap()) as usize;
        Self::check(channel, kind, len)?;
        let mut payload = vec![0; len];
        from.read_exact(&mut payload)?;
        Ok(Some(Self {
            channel,
            kind,
            payload,
        }))
    }

    pub fn write(&self, mut to: impl Write) -> io::Result<()> {
        Self::check(self.channel, self.kind, self.payload.len())?;
        let mut header = [0; 9];
        header[..4].copy_from_slice(&self.channel.to_be_bytes());
        header[4] = self.kind as u8;
        header[5..].copy_from_slice(&(self.payload.len() as u32).to_be_bytes());
        to.write_all(&header)?;
        to.write_all(&self.payload)
    }

    pub fn empty(channel: u32, kind: Kind) -> Self {
        Self {
            channel,
            kind,
            payload: vec![],
        }
    }
}

/// All control messages carry their own schema version. Keeping credential use
/// in the laptop broker means no variant can return a credential.
#[derive(Serialize, Deserialize)]
pub struct Control {
    pub v: u8,
    #[serde(flatten)]
    pub message: Message,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Message {
    Hello {
        build: String,
    },
    Machine {
        build: String,
        os: String,
        arch: String,
        home: String,
        data: String,
        capabilities: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        link: Option<crate::Uuid>,
    },
    PortDial {
        channel: u32,
        port: std::num::NonZeroU16,
    },
    PortOpened {
        channel: u32,
    },
    OpenFolder {
        id: u32,
        path: String,
    },
    FolderOpened {
        id: u32,
    },
    /// A program in `terminal` asked for a browser. The laptop decides, and
    /// its answer says only that the request arrived.
    OpenPage {
        id: u32,
        terminal: crate::Uuid,
        address: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        program: Option<String>,
    },
    PageTaken {
        id: u32,
    },
    KeyRequest {
        id: u32,
        grant: crate::Uuid,
        usage: KeyUse,
        input: String,
    },
    KeyResult {
        id: u32,
        result: String,
    },
    Containers {
        id: u32,
        runtime: crate::target::Runtime,
    },
    ContainerList {
        id: u32,
        containers: Vec<Container>,
    },
    Error {
        id: Option<u32>,
        channel: Option<u32>,
        code: ErrorCode,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum KeyUse {
    SpeechTranscription,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Unsupported,
    Denied,
    Unavailable,
    Busy,
    Invalid,
}

#[derive(Serialize, Deserialize)]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
}

impl Control {
    pub fn encode(message: Message) -> io::Result<Frame> {
        let kind = if matches!(message, Message::PortDial { .. }) {
            Kind::PortDial
        } else {
            Kind::Control
        };
        let payload = serde_json::to_vec(&Self {
            v: VERSION,
            message,
        })?;
        Frame::check(0, kind, payload.len())?;
        Ok(Frame {
            channel: 0,
            kind,
            payload,
        })
    }

    pub fn decode(frame: &Frame) -> io::Result<Message> {
        let value: Self = serde_json::from_slice(&frame.payload).map_err(|_| invalid())?;
        if value.v != VERSION
            || frame.channel != 0
            || !matches!(frame.kind, Kind::PortDial | Kind::Control)
            || matches!(value.message, Message::PortDial { .. }) != (frame.kind == Kind::PortDial)
        {
            return Err(invalid());
        }
        Ok(value.message)
    }
}
