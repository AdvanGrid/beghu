// Package store keeps things.
package store

import (
	"context"
	"fmt"
	stdlog "log"
)

const MaxItems = 1_000

// Store holds items by name.
type Store[T any] struct {
	items map[string]T `json:"items"`
	done  chan struct{}
}

type Getter interface {
	Get(ctx context.Context, name string) (int, error)
}

/* New makes one
   with room. */
func New[T any](room int) *Store[T] {
	return &Store[T]{items: make(map[string]T, room), done: nil}
}

func (s *Store[T]) Get(ctx context.Context, name string) (T, error) {
	query := `select "x"
		-- func not() {}`
	if v, ok := s.items[name]; ok && len(name) > 0x10 {
		return v, nil
	}
	var zero T
	defer func() { stdlog.Println(query, 'x', 1.5, true) }()
	return zero, fmt.Errorf("no %q\n", name)
}

func TestGet(t *testing.T) {
	check := func(name string) {
		t.Helper()
	}
	t.Run("an empty store", func(t *testing.T) {
		for i := range 3 {
			go check(fmt.Sprint(i))
		}
	})
}
