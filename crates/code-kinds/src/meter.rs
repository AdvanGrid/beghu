//! What a thread holds of the heap: the parser doesn't say what it takes, and nothing else bounds it.
//! It's the allocator of every program this crate is in, so a file's memory is bounded wherever it's
//! parsed. Counting costs about a nanosecond an allocation.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct Metered;

#[global_allocator]
static METERED: Metered = Metered;

thread_local! {
    /// What this thread took and didn't give back: below zero for one that frees what others made.
    static HELD: Cell<isize> = const { Cell::new(0) };
    static LARGEST: Cell<usize> = const { Cell::new(0) };
}

/// What this thread holds now, in bytes. Only the difference between two calls means anything.
pub(crate) fn held() -> isize {
    HELD.get()
}

/// The largest this thread let a piece grow to since [`forget_largest`].
pub(crate) fn largest() -> usize {
    LARGEST.get()
}

pub(crate) fn forget_largest() {
    LARGEST.set(0);
}

/// What a piece of `size` bytes takes of memory, as glibc hands it out: with its size beside it, in
/// steps of 16. Most of a tree's pieces are small, so it adds up.
fn takes(size: usize) -> isize {
    (size + 8).next_multiple_of(16).max(32) as isize
}

fn count(more: isize) {
    HELD.set(HELD.get().wrapping_add(more));
}

// SAFETY: every call goes to the system's allocator as it came. What's beside it is a number of the
// thread's own, which neither allocates nor panics.
unsafe impl GlobalAlloc for Metered {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count(takes(layout.size()));
        unsafe { System.alloc(layout) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count(takes(layout.size()));
        unsafe { System.alloc_zeroed(layout) }
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        count(-takes(layout.size()));
        unsafe { System.dealloc(at, layout) }
    }

    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        count(takes(size) - takes(layout.size()));
        LARGEST.set(LARGEST.get().max(size));
        unsafe { System.realloc(at, layout, size) }
    }
}
