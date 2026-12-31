//! Reconciliation decisions have no I/O. The host supplies a fresh observation
//! and must still validate the checkout and write guards before applying it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Destination {
    /// No local installation requested (including an explicit disconnect).
    Library,
    /// A selected folder is temporarily unavailable or waiting for setup.
    Paused,
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Current,
    CacheOnly,
    Apply,
    Wait,
}

impl Destination {
    /// A cached revision is not proof that a particular installation is current.
    /// Avoid even reading local package paths while the checkout is untrusted.
    pub fn plan(self, cached: bool, installed: impl FnOnce() -> bool) -> Action {
        match self {
            Self::Ready if cached && installed() => Action::Current,
            Self::Ready => Action::Apply,
            _ if !cached => Action::CacheOnly,
            Self::Library => Action::Current,
            Self::Paused => Action::Wait,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Equivalent,
    LocalOnly,
    RemoteOnly,
    Diverged,
}

/// Compare whole values, including absence. Diverged means the content-specific
/// merger must prove it can retain both edits, or preserve both for review.
pub fn compare<T: Eq>(base: &T, local: &T, remote: &T) -> Change {
    if local == remote {
        Change::Equivalent
    } else if base == local {
        Change::RemoteOnly
    } else if base == remote {
        Change::LocalOnly
    } else {
        Change::Diverged
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocked_destinations_cache_once_without_inspecting_local_files() {
        for target in [Destination::Library, Destination::Paused] {
            assert_eq!(target.plan(false, || panic!()), Action::CacheOnly);
            assert_eq!(
                target.plan(true, || panic!()),
                if target == Destination::Library {
                    Action::Current
                } else {
                    Action::Wait
                }
            );
        }
        assert_eq!(Destination::Ready.plan(true, || false), Action::Apply);
        assert_eq!(Destination::Ready.plan(true, || true), Action::Current);
        assert_eq!(Destination::Ready.plan(false, || panic!()), Action::Apply);
    }

    #[test]
    fn offline_replicas_include_creates_deletes_and_edit_delete_conflicts() {
        let versions = [None, Some(1), Some(2), Some(3)];
        for base in versions {
            for local in versions {
                for remote in versions {
                    match compare(&base, &local, &remote) {
                        Change::Equivalent => assert_eq!(local, remote),
                        Change::LocalOnly => assert_eq!((remote, local != base), (base, true)),
                        Change::RemoteOnly => assert_eq!((local, remote != base), (base, true)),
                        Change::Diverged => {
                            assert!(local != base && remote != base && local != remote)
                        }
                    }
                }
            }
        }
    }
}
