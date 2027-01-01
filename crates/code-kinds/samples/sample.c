#include <stdio.h>
#include "point.h"
#define MAX_POINTS 100
#define SQUARE(x) ((x) * (x))

/* A point
   on a map. */
typedef struct point {
    double x;
    const char *label;
} point_t;

enum shape { DOT = 1, LINE };

#ifdef DEBUG
static unsigned int count = 0;
#endif

// Makes one.
static point_t *point_new(double x, const char *label)
{
    point_t *p = malloc(sizeof(point_t));
    if (p == NULL) return NULL;
    p->x = SQUARE(x) + 0x1F;
    p->label = label ? label : "none\n";
    return p;
}

int main(int argc, char **argv) {
    for (int i = 0; i < MAX_POINTS; i++) {
        switch (argv[0][i]) {
        case '\0': goto done;
        default: printf("%c", argv[0][i]);
        }
    }
done:
    return true;
}
