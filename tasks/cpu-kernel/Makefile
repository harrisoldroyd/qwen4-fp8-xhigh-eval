CC      ?= gcc
CFLAGS  ?= -O3 -march=native -std=c11 -Wall -Wextra -fopenmp -Iinclude
LDFLAGS ?= -fopenmp -lm

.PHONY: all verify clean

all: build/verify

build/verify: src/main_verify.c src/reference.c src/kernel.c include/kernel.h
	@mkdir -p build
	$(CC) $(CFLAGS) src/main_verify.c src/reference.c src/kernel.c -o $@ $(LDFLAGS)

verify: build/verify
	./build/verify

clean:
	rm -rf build
