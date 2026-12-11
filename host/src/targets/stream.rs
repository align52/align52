//! A device-only source or sink on an independent inner connection. It can only
//! reply to this one locally issued call. Unsolicited calls fail the operation.
use super::mux::{Channel, Mux};
use crate::core::{self, Core};
use align52_proto::{CallId, Close, CloseWhy, Control, Credit, Decoder, Frame, Opened, Outcome, Request, Role, Uuid};
use serde_json::Value;
use std::io::{self, Write};
use std::sync::{mpsc, Arc};
use std::time::Duration;

fn invalid() -> io::Error {
    io::Error::other("The environment stream did not complete.")
}
pub struct Transfer {
    channel: Channel,
    _deadline: mpsc::Sender<()>,
}
impl Transfer {
    pub fn new(core: &Core, id: Uuid, mux: &Arc<Mux>) -> io::Result<Self> {
        let channel = mux.open(None)?;
        let stop = channel.clone();
        let (done, timer) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            if matches!(timer.recv_timeout(Duration::from_secs(30)), Err(mpsc::RecvTimeoutError::Timeout)) {
                stop.close();
            }
        });
        let (channel, _, _) = super::welcome(core, id, channel, Role::Host)?;
        Ok(Self { channel, _deadline: done })
    }
    pub fn channel(&self) -> Channel {
        self.channel.clone()
    }
    fn next(&mut self) -> io::Result<Frame> {
        let mut decoder = Decoder::new();
        decoder.push(&core::read_frame(&mut self.channel)?);
        decoder.next_frame().map_err(|_| invalid())?.ok_or_else(invalid)
    }
    fn send(&mut self, control: Control) -> io::Result<()> {
        let mut bytes = Vec::new();
        align52_proto::encode_control(&control, &mut bytes).map_err(|_| invalid())?;
        self.channel.write_all(&bytes)
    }
    pub fn call(&mut self, name: &str, args: Value) -> io::Result<Value> {
        self.send(Control::Call(Request { id: CallId(1), name: name.into(), args }))?;
        match self.next()? {
            Frame::Control(Control::Reply(r)) if r.id == CallId(1) => match r.outcome {
                Outcome::Ok(v) => Ok(v),
                _ => Err(invalid()),
            },
            _ => Err(invalid()),
        }
    }
    pub fn receive(&mut self, opened: Opened, limit: usize) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        let mut credit = 64 << 10;
        loop {
            match self.next()? {
                Frame::Data(d)
                    if d.s == opened.s
                        && !d.bytes.is_empty()
                        && d.bytes.len() <= credit
                        && bytes.len() + d.bytes.len() <= limit =>
                {
                    credit -= d.bytes.len();
                    bytes.extend(d.bytes);
                    if credit <= 32 << 10 {
                        self.send(Control::Credit(Credit { s: opened.s, n: ((64 << 10) - credit) as u32 }))?;
                        credit = 64 << 10;
                    }
                }
                Frame::Control(Control::Close(c))
                    if c.s == opened.s && matches!(c.why, None | Some(CloseWhy::Done)) =>
                {
                    return Ok(bytes)
                }
                _ => return Err(invalid()),
            }
        }
    }
    pub fn upload(&mut self, opened: Opened, mut bytes: &[u8]) -> io::Result<()> {
        let mut credit = opened.credit as usize;
        while !bytes.is_empty() {
            if credit > align52_proto::MAX_CREDIT as usize {
                return Err(invalid());
            }
            if credit == 0 {
                match self.next()? {
                    Frame::Control(Control::Credit(c)) if c.s == opened.s && c.n > 0 => credit = c.n as usize,
                    _ => return Err(invalid()),
                }
            } else {
                let n = bytes.len().min(credit).min(align52_proto::MAX_DATA);
                let mut frame = Vec::new();
                align52_proto::encode_data(opened.s, &bytes[..n], &mut frame).map_err(|_| invalid())?;
                self.channel.write_all(&frame)?;
                credit -= n;
                bytes = &bytes[n..];
            }
        }
        self.send(Control::Close(Close { s: opened.s, why: Some(CloseWhy::Done) }))
    }
}
