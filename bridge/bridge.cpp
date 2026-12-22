#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>

#include "td/telegram/td_json_client.h"
#include "td/telegram/td_log.h"

int main() {
  const char *verbosity = std::getenv("TD_VERBOSITY");
  td_set_log_verbosity_level(verbosity == nullptr ? 0 : std::atoi(verbosity));
  const int client_id = td_create_client_id();
  std::atomic<bool> input_done(false);

  std::thread reader([&]() {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (line.empty()) {
        continue;
      }
      td_send(client_id, line.c_str());
    }
    input_done.store(true);
  });

  int idle = 0;
  while (true) {
    const char *event = td_receive(0.2);
    if (event != nullptr) {
      std::printf("%s\n", event);
      std::fflush(stdout);
      idle = 0;
      continue;
    }
    if (input_done.load()) {
      if (++idle >= 10) {
        break;
      }
    }
  }

  reader.join();
  return 0;
}
