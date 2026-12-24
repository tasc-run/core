idf_component_register(SRCS "main.c" "shell.c" "screen.c"
                       INCLUDE_DIRS "."
                       PRIV_REQUIRES esp_driver_uart nvs_flash esp_app_format esp_system)
