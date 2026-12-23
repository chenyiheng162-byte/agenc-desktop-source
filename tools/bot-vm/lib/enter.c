// The first program of a bench computer. It starts under the shim, so the program it names is looked up
// in the computer's own folders.
#include <stdio.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc < 2) return 2;
  execvp(argv[1], argv + 1);
  perror(argv[1]);
  return 127;
}
