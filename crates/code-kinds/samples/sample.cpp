#include <string>
#pragma once

namespace app::store {

// A cache.
template <typename T, int N = 4>
class Cache final : public Base<T> {
public:
    explicit Cache(std::string name) : name_(std::move(name)) {}
    virtual ~Cache() { delete[] items_; }

    const T &get(size_t at) const override {
        if (at >= N) throw std::out_of_range("no such item");
        return this->items_[at];
    }

    bool operator==(const Cache &other) const noexcept;

private:
    std::string name_;
    T *items_ = nullptr;
};

template <typename T, int N>
bool Cache<T, N>::operator==(const Cache &other) const noexcept {
    return name_ == other.name_;
}

struct Point { double x = 1.5; };

auto Point_far(const Point &p) -> bool {
    constexpr auto text = R"(
        int not_code() {}
    )";
    auto close = [&](double x) { return x < 10'000 && !std::string(text).empty(); };
    return !close(p.x);
}

void Store::open(int flags) { using namespace std; }

}  // namespace app::store

TEST(Cache, KeepsItsName) {
    EXPECT_EQ(app::store::Cache<int>("a").name(), "a");
}
